import { isChunkReloadPending } from './chunkLoadErrors';
import axios from 'axios';
import { isRouteErrorResponse } from 'react-router';
import { isExpectedTransportFailure, reportApplicationIncident, type RuntimeCategory } from '../api/operatorAlerts';
import { normalizeBasePath } from '../utils/basePath';

function firstFrame(error: Error): string | undefined {
  // Read only the first frame's site locally. A vendor/extension calling app
  // code later in a trace doesn't make the originating frame application-owned.
  const frame = error.stack?.split('\n').find(line => /^\s*at\s|@\w+:/.test(line));
  return frame?.match(/(?:https?|[\w-]+-extension):\/\/[^\s)]+/)?.[0];
}

function ownedScript(site: string): boolean {
  try {
    const url = new URL(site.replace(/:\d+(?::\d+)?$/, ''));
    if (url.origin !== window.location.origin) return false;
    const base = normalizeBasePath(import.meta.env.BASE_URL);
    if (!url.pathname.startsWith(base)) return false;
    const path = url.pathname.slice(base.length);
    return /^assets\/[\w.-]+\.js$/.test(path) || (import.meta.env.DEV && /^src\/.+\.[tj]sx?$/.test(path));
  } catch {
    return false;
  }
}

export function hasApplicationErrorSite(error: unknown, filename?: string): boolean {
  const site = filename || (error instanceof Error ? firstFrame(error) : undefined);
  // These dependency-only chunks are explicitly named by Vite's manualChunks.
  return Boolean(site && ownedScript(site) && !/\/assets\/(?:react|mui|muiIcons|muiDataGrid|i18n)-[^/]+\.js(?:[:?#]|$)/.test(site));
}

export function reportRuntimeIncident(
  error: unknown, category: RuntimeCategory, filename?: string, routeArea?: unknown,
): boolean {
  if (isExpectedTransportFailure(error) || axios.isAxiosError(error) || isRouteErrorResponse(error)
    || (error instanceof Error && (axios.isAxiosError(error.cause) || error.name === 'AuthApiError'))) return false;
  if (category === 'chunk_recovery' && isChunkReloadPending()) return false;
  const site = filename || (error instanceof Error ? firstFrame(error) : undefined);
  if (site && !ownedScript(site)) return false;
  if (category === 'application_error' || category === 'application_rejection') {
    if (!hasApplicationErrorSite(error, filename)) return false;
  }
  reportApplicationIncident(error, category, 'app_runtime', 0, 'unknown', 'unknown', { routeArea });
  return true;
}
