import { publishAreaRemovalChange } from './areaRemovalChanges';
import { linkedSeasonId } from '../seasons/activeSeasonStorage';
import axios from 'axios';
import { assertActiveProject } from './projectRequestScope';
import type { InternalAxiosRequestConfig } from 'axios';
import i18n from 'i18next';
import {
  isAuthenticationExpiredError,
  isMaintenanceRefusalError,
  isMissingProjectHeaderError,
} from './errors';
import { createAuthenticationExpiredEvent } from '../auth/authEvents';
import { FALLBACK_LANGUAGE } from '../i18n/languages';
import { normalizeBasePath } from '../utils/basePath';
import { readCookie } from '../utils/cookies';
import { API_REQUEST_TIMEOUT_MS } from './requestTimeout';
import { createCachingAdapter } from './responseCache';
import {
  getUnavailableRetryDecision,
  isDeployAnnouncementRequest,
  waitForRetry,
} from './unavailableRetry';
import {
  beginWaitingRead,
  endWaitingRead,
  noteMaintenanceRefusal,
} from '../deployAnnouncement/deployStatusStore';
import {
  geometryPreviewRequest,
  requestGeometryChange,
} from '../components/hierarchy/geometryChange/geometryChangeBridge';

const PROD_API_PATH = '/api';

export function computeProdApiPath(viteBasePath?: string): string {
  const normalizedBasePath = normalizeBasePath(viteBasePath);
  if (normalizedBasePath === '/') {
    return PROD_API_PATH;
  }
  return `${normalizedBasePath.slice(0, -1)}${PROD_API_PATH}`;
}

function isLoopbackHostname(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname.toLowerCase());
}

function getBrowserHostname(): string | undefined {
  if (typeof window === 'undefined') {
    return undefined;
  }
  return window.location.hostname;
}

export function normalizeDevApiBaseURL(viteApiBaseUrl: string, browserHostname?: string): string {
  if (!viteApiBaseUrl) {
    return PROD_API_PATH;
  }

  try {
    const parsed = new URL(viteApiBaseUrl);
    const currentHostname = browserHostname ?? getBrowserHostname();
    if (currentHostname && !isLoopbackHostname(currentHostname) && isLoopbackHostname(parsed.hostname)) {
      parsed.hostname = currentHostname;
      return parsed.toString().replace(/\/$/, '');
    }
  } catch {
    return viteApiBaseUrl;
  }

  return viteApiBaseUrl;
}

/**
 * Computes the baseURL based on environment flags and API base URL configuration.
 *
 * In production, always uses PROD_API_PATH to prevent accidental server misconfiguration.
 * In development, allows VITE_API_BASE_URL to override for flexibility. When the frontend
 * is opened from another LAN device, localhost overrides are mapped to that LAN host.
 *
 * @param isProd - Whether the build is production.
 * @param viteApiBaseUrl - Base URL from VITE_API_BASE_URL environment variable (dev only).
 * @param viteBasePath - Base path from Vite (import.meta.env.BASE_URL), used in production.
 * @param browserHostname - Browser hostname override, primarily for tests.
 * @returns The computed base URL.
 */
export function computeBaseURL(
  isProd: boolean,
  viteApiBaseUrl?: string,
  viteBasePath?: string,
  browserHostname?: string,
): string {
  if (isProd) {
    return computeProdApiPath(viteBasePath);
  }
  return normalizeDevApiBaseURL(viteApiBaseUrl || PROD_API_PATH, browserHostname);
}

export function validateBaseURL(isProd: boolean, baseURL: string): void {
  if (isProd && baseURL.includes('localhost')) {
    throw new Error(
      `[httpClient] FATAL: baseURL must not contain "localhost" in production! Current baseURL: ${baseURL}`
    );
  }
}

const baseURL = computeBaseURL(import.meta.env.PROD, import.meta.env.VITE_API_BASE_URL, import.meta.env.BASE_URL);
validateBaseURL(import.meta.env.PROD, baseURL);

const httpClient = axios.create({
  baseURL,
  withCredentials: true,
  timeout: API_REQUEST_TIMEOUT_MS,
  headers: {
    'Content-Type': 'application/json',
  },
});

if (import.meta.env.MODE !== 'test') {
  httpClient.defaults.adapter = createCachingAdapter(axios.getAdapter(httpClient.defaults.adapter));
}

const requestStartedAt = new WeakMap<InternalAxiosRequestConfig, number>();

httpClient.interceptors.request.use((config) => {
  requestStartedAt.set(config, Date.now());

  if (config.data instanceof FormData) {
    if (config.headers && typeof config.headers === 'object') {
      delete config.headers['Content-Type'];
    }
    // An upload's duration depends on the file and the user's connection.
    config.timeout = 0;
  }

  // Read fresh from localStorage on every request (not from React state) so a
  // project switch takes effect immediately for any request in flight, and so
  // this stays correct across the full-page reload that AuthContext triggers
  // after switchActiveProject(). See docs/architecture-overview.md
  // ("Project, user, and permission model").
  const activeProjectId = window.localStorage.getItem('activeProjectId');
  if (config.expectedProjectId !== undefined) assertActiveProject(config.expectedProjectId, activeProjectId);
  if (activeProjectId) {
    config.headers = config.headers ?? {};
    config.headers['X-Project-Id'] = activeProjectId;

    // Namespaced per project (see `activeSeasonStorage.ts`) so switching
    // projects never leaks a stale season id from a previous project.
    const activeSeasonId = linkedSeasonId()?.toString() ?? window.localStorage.getItem(`activeSeasonId:${activeProjectId}`);
    if (activeSeasonId && !config.headers.has('X-Season-Id')) {
      config.headers['X-Season-Id'] = activeSeasonId;
    }
  }


  // Tell the API which language to resolve public crop-library content in.
  // Read fresh per request (like X-Project-Id above) so a language switch
  // applies to everything fetched afterwards without a reload. Only public
  // library text is affected — user-entered project content is always served
  // exactly as it was typed.
  config.headers = config.headers ?? {};
  config.headers['Accept-Language'] = i18n.resolvedLanguage ?? i18n.language ?? FALLBACK_LANGUAGE;

  const method = (config.method ?? 'get').toLowerCase();
  if (['post', 'put', 'patch', 'delete'].includes(method)) {
    const csrfToken = readCookie('csrftoken');
    if (csrfToken) {
      config.headers = config.headers ?? {};
      config.headers['X-CSRFToken'] = csrfToken;
    }
  }

  return config;
});

interface RetriableRequestConfig extends InternalAxiosRequestConfig {
  _retriedMissingProjectHeader?: boolean;
  _geometryChangeConfirmed?: boolean;
  _unavailableRetries?: number;
  _waitingForUpdate?: boolean;
  _updateWaitStartedAt?: number;
}

function retryMetadataAfterGeometryChange(config: RetriableRequestConfig) {
  const data = typeof config.data === 'string' ? JSON.parse(config.data) : config.data;
  const metadata = { ...data };
  for (const key of [
    'length_m', 'width_m', 'area_sqm', 'field', 'location', 'layout', 'location_boundary',
    'graphic_position_edit',
  ]) {
    delete metadata[key];
  }
  return Object.keys(metadata).length > 0
    ? httpClient({ ...config, method: 'patch', data: metadata })
    : httpClient({ ...config, method: 'get', data: undefined });
}

httpClient.interceptors.response.use(
  (response) => {
    const config = response.config as RetriableRequestConfig;
    if (config._waitingForUpdate) {
      config._waitingForUpdate = false;
      endWaitingRead();
    }
    const { method, url } = response.config;
    const removalCommitted = url === '/growing-area-removal/confirm/' || /^\/history\/batch\/\d+\/revert\/$/.test(url ?? '');
    if (method && ['post', 'put', 'patch', 'delete'].includes(method)
      && (removalCommitted || /^\/(planting-plans|tasks|crop-losses|harvests|beds|fields|locations)\//.test(url ?? ''))
      && !url?.includes('preview')) {
      const projectId = response.config.headers.get('X-Project-Id');
      if (projectId) publishAreaRemovalChange(String(projectId), removalCommitted);
    }
    return response;
  },
  async (error) => {
    if (isAuthenticationExpiredError(error) && typeof window !== 'undefined') {
      const startedAt = error.config
        ? requestStartedAt.get(error.config as InternalAxiosRequestConfig)
        : undefined;
      window.dispatchEvent(createAuthenticationExpiredEvent(startedAt ?? Date.now()));
    }

    // See isMissingProjectHeaderError: this specific 400 is transient
    // whenever it races a concurrent change to the shared `activeProjectId`
    // localStorage value (e.g. another browser tab for this origin starting
    // or ending its own session). Retry once, after a short delay to let
    // that concurrent write land, but only while localStorage currently has
    // a project id to retry with — otherwise this genuinely has none and the
    // retry would just fail the same way.
    const config = error.config as RetriableRequestConfig | undefined;
    if (isMaintenanceRefusalError(error) && !isDeployAnnouncementRequest(config?.url)) {
      noteMaintenanceRefusal();
    }
    if (
      config
      && !config._retriedMissingProjectHeader
      && isMissingProjectHeaderError(error)
      && typeof window !== 'undefined'
      && window.localStorage.getItem('activeProjectId')
    ) {
      config._retriedMissingProjectHeader = true;
      await new Promise((resolve) => window.setTimeout(resolve, 150));
      return httpClient(config);
    }

    // Safe reads wait out a deploy or backend restart (`unavailableRetry.ts`);
    // writes are never replayed.
    const decision = config
      ? getUnavailableRetryDecision(error, config._unavailableRetries ?? 0, {
        waitStartedAt: config._updateWaitStartedAt ?? null,
      })
      : null;
    if (config && decision !== null) {
      if (decision.waitForUpdate && !config._waitingForUpdate) {
        config._waitingForUpdate = true;
        config._updateWaitStartedAt = performance.now();
        beginWaitingRead();
      }
      config._unavailableRetries = (config._unavailableRetries ?? 0) + 1;
      await waitForRetry(decision.delayMs, config.signal);
      if (config.signal?.aborted) {
        if (config._waitingForUpdate) {
          config._waitingForUpdate = false;
          endWaitingRead();
        }
        return Promise.reject(new axios.CanceledError());
      }
      return httpClient(config);
    }
    if (config?._waitingForUpdate) {
      config._waitingForUpdate = false;
      endWaitingRead();
    }

    // Confirmation writes the dated version. Retry only unrelated metadata from
    // the editor, since its selected date may still resolve another version.
    const geometryRequest = geometryPreviewRequest(error);
    if (config && geometryRequest && !config._geometryChangeConfirmed) {
      const result = await requestGeometryChange(geometryRequest);
      if (typeof result === 'object') return Promise.reject(result.failure);
      if (result) {
        config._geometryChangeConfirmed = true;
        // Confirmation already saved the checked Graphic resize and any handle placement.
        if (geometryRequest.graphic_resize || config.params?.geometry_action === 'correction') {
          return httpClient({ ...config, method: 'get', data: undefined, params: undefined });
        }
        return retryMetadataAfterGeometryChange(config);
      }
    }

    return Promise.reject(error);
  },
);

export default httpClient;
