import axios from 'axios';
import i18n from 'i18next';
import saveDiagnostics from '../../../backend/farm/common/save_diagnostics.json';
import { normalizeLanguageTag } from '../i18n/languages';
import { normalizeBasePath } from '../utils/basePath';
import { readCookie } from '../utils/cookies';

export type SaveOperation = 'api_action' | 'grid_save' | 'crop_save' | 'plan_save' | 'area_save' | 'supplier_save';
export type RuntimeCategory = 'route_render' | 'application_error' | 'application_rejection' | 'chunk_recovery';
export type ApiCategory = 'unknown_field' | 'unknown_code' | 'unknown_message' | 'missing_translation' | 'invalid_shape' | 'save_failure';

const routeAreas = [
  'public', 'auth', 'projects', 'dashboard', 'areas', 'crops', 'library', 'planting_plans',
  'calendar', 'harvest', 'demand', 'suppliers', 'notifications',
] as const;
export type RouteArea = typeof routeAreas[number];
// Mirrors ERROR_CLASSES in backend/accounts/operator_alerts.py.
const errorClasses = [
  'Error', 'NotFoundError', 'HierarchyRequestError', 'InvalidStateError', 'TypeError', 'RangeError',
  'ReferenceError', 'SyntaxError', 'SecurityError', 'QuotaExceededError',
] as const;

/** Only an allowlisted error name may leave the browser, never a message or stack. */
function errorClass(error: unknown): string {
  const name = error && typeof error === 'object' && 'name' in error ? error.name : undefined;
  return errorClasses.find(known => known === name) ?? 'other';
}

const fields = new Set(['rotation_break_years', 'name', 'homepage_url', 'area_input_unit', 'area_input_value', 'supplier_id']);
const codes = new Set(['required', 'invalid_integer', 'invalid', 'blank', 'null', 'min_length', 'unique']);
const reported = new WeakSet<object>();

export function isExpectedTransportFailure(error: unknown): boolean {
  if (navigator.onLine === false || axios.isCancel(error)) return true;
  if (axios.isAxiosError(error)) return !error.response || error.code === 'ERR_CANCELED';
  return error instanceof Error && (
    ['AbortError', 'TimeoutError', 'NetworkError'].includes(error.name)
    || ['failed to fetch', 'networkerror when attempting to fetch resource.', 'load failed'].includes(error.message.toLowerCase())
  );
}

/** Match only the unresolved field. Other fields may already have localized successfully. */
function saveSample(error: unknown, field: string) {
  if (!axios.isAxiosError(error)) return;
  const header: unknown = error.response?.headers?.['x-save-validation'];
  if (typeof header !== 'string' || header.length > 1024) return;
  const [action, ...pairs] = header.split(' ');
  if (!Object.hasOwn(saveDiagnostics.actions, action) || pairs.length > 8) return;
  if (!saveDiagnostics.fields.includes(field)) return { action, source_field: 'unmapped', rule: 'unavailable' };
  const prefix = `${field}:`;
  const rule = pairs.find(pair => pair.startsWith(prefix))?.slice(prefix.length);
  return { action, source_field: field, rule: rule && saveDiagnostics.rules.includes(rule) ? rule : 'unavailable' };
}

export function reportApplicationIncident(
  error: unknown, category: ApiCategory | RuntimeCategory, operation: SaveOperation | 'app_runtime',
  status = 0, field = '', code = '',
  sample?: { routeArea?: unknown; sourceField?: string; namespace?: string; translationKey?: string },
): void {
  if (navigator.onLine === false || (error && typeof error === 'object' && reported.has(error))) return;
  const isRuntimeMissingTranslation = category === 'missing_translation' && operation === 'app_runtime';
  if (isRuntimeMissingTranslation && (!sample?.namespace || !sample?.translationKey)) return;
  if (error && typeof error === 'object') reported.add(error);
  // A separate, same-origin fetch cannot invoke application interceptors or
  // attach project headers. Its failure must never enter global error handling.
  // `strict-origin` keeps the page path out of the Referer; `no-referrer` would
  // make Firefox and WebKit send `Origin: null`, which fails the session CSRF check.
  void (async () => {
    const csrf = readCookie('csrftoken');
    await fetch(`${normalizeBasePath(import.meta.env.BASE_URL)}api/client-errors/application/`, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', referrerPolicy: 'strict-origin',
      headers: { 'Content-Type': 'application/json', ...(csrf && { 'X-CSRFToken': csrf }) },
      body: JSON.stringify({
        ...(category === 'route_render' && {
          area: routeAreas.find(area => area === sample?.routeArea) ?? 'unknown',
          client_release: import.meta.env.CLIENT_RELEASE,
          error_class: errorClass(error),
        }),
        ...(isRuntimeMissingTranslation && {
          namespace: sample?.namespace,
          translation_key: sample?.translationKey,
        }),
        ...(status === 400 && saveSample(error, sample?.sourceField ?? '')),
        category, operation, status, field: fields.has(field) ? field : 'unknown',
        code: codes.has(code) ? code : 'unknown', locale: normalizeLanguageTag(i18n.language) ?? 'unknown',
      }),
    });
  })().catch(() => undefined);
}
