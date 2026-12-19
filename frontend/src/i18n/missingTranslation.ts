/**
 * Production runtime safeguards for missing translation keys (#2833):
 * - Converts unresolved key paths into a neutral, readable stand-in derived
 *   from the last key segment (never falling back to another language's copy).
 * - Reports missing keys once per (namespace, key) via the existing
 *   `missing_translation` / `app_runtime` incident path, carrying only key and
 *   namespace — never rendered text, interpolation values, URLs, IDs or account
 *   data — and suppressing unloaded lazy bundles and deliberate fallbacks.
 */

export const MISSING_TRANSLATION_KEY_PATTERN = /^[A-Za-z0-9_.-]{1,160}$/;
const MAX_REPORTED_KEYS_PER_SESSION = 200;

/**
 * Turns a raw translation key path (e.g.
 * `library.publishWizard.comparison.fields.light_requirement` or `fooBar`) into
 * a neutral readable stand-in (`"Light requirement"`, `"Foo bar"`).
 */
export function formatMissingKeyFallback(key: string): string {
  const withoutNamespace = key.includes(':') ? key.slice(key.lastIndexOf(':') + 1) : key;
  const segments = withoutNamespace.split('.').filter(Boolean);
  const lastSegment = segments[segments.length - 1] ?? withoutNamespace;
  const words = lastSegment
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return key;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * i18next `parseMissingKeyHandler` callback. Preserves explicit `defaultValue`
 * fallbacks (including empty strings) and replaces bare raw keys with a
 * readable stand-in.
 */
export function parseMissingKey(key: string, defaultValue?: string): string {
  if (defaultValue !== undefined) {
    return defaultValue;
  }
  return formatMissingKeyFallback(key);
}

/** Whether a `t()` call passed an explicit fallback (`defaultValue` / `defaultValue_*`). */
export function hasExplicitDefaultValue(options: unknown): boolean {
  if (typeof options === 'string') return true;
  if (!options || typeof options !== 'object') return false;
  for (const [prop, value] of Object.entries(options as Record<string, unknown>)) {
    if (
      (prop === 'defaultValue' || prop.startsWith('defaultValue_'))
      && value !== undefined
      && value !== null
    ) {
      return true;
    }
  }
  return false;
}

export interface MissingKeyHandlerOptions {
  isProduction: boolean;
  allowedNamespaces: ReadonlySet<string>;
  hasResourceBundle: (language: string, namespace: string) => boolean;
  existsInAnyLoadedLanguage: (namespace: string, key: string, count?: number) => boolean;
  report: (namespace: string, key: string) => void;
}

export function createMissingKeyHandler({
  isProduction,
  allowedNamespaces,
  hasResourceBundle,
  existsInAnyLoadedLanguage,
  report,
}: MissingKeyHandlerOptions) {
  const reportedKeys = new Set<string>();

  return (
    lngs: readonly string[],
    namespace: string,
    key: string,
    _fallbackValue: string,
    _updateMissing: boolean,
    options?: unknown,
  ): void => {
    if (!isProduction) return;
    if (hasExplicitDefaultValue(options)) return;
    if (!namespace || !key || !allowedNamespaces.has(namespace)) return;
    if (!MISSING_TRANSLATION_KEY_PATTERN.test(key)) return;

    const targetLanguages = Array.isArray(lngs) ? lngs.filter(Boolean) : [];
    if (targetLanguages.length === 0) return;
    // Suppress false alarms while lazy language bundles are still downloading
    // or during a language switch.
    if (!targetLanguages.every((language) => hasResourceBundle(language, namespace))) return;

    const countOption = (
      options && typeof options === 'object' && 'count' in options
      && typeof (options as { count?: unknown }).count === 'number'
    )
      ? (options as { count: number }).count
      : undefined;
    if (existsInAnyLoadedLanguage(namespace, key, countOption)) return;

    const fingerprint = `${namespace}:${key}`;
    if (reportedKeys.has(fingerprint) || reportedKeys.size >= MAX_REPORTED_KEYS_PER_SESSION) return;
    reportedKeys.add(fingerprint);
    report(namespace, key);
  };
}
