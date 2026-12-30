/**
 * British or US English: the same texts, different date notation.
 *
 * The variant is not a language: i18next, bundles, content lookups and the
 * backend only ever see `en`. Only `utils/dateFormat.ts` and the units of a new
 * project ask which one is active. An explicit choice decides it; with the automatic setting each
 * device does, from its browser language and time zone. The time zone is read
 * here only, never stored or sent. Public pages are the same for everyone and
 * therefore always British.
 */

import i18n from 'i18next';
import { useTranslation } from 'react-i18next';

import {
  AUTO_LANGUAGE,
  US_ENGLISH,
  type LanguagePreference,
  normalizeLanguageTag,
  readStoredLanguagePreference,
} from './languages';
import { getRouteLanguage } from './routeLanguage';

export type EnglishVariant = 'en-GB' | typeof US_ENGLISH;

/** IANA zones of the 50 states and DC; `America/` alone also covers Canada and Latin America. */
const US_TIME_ZONES: ReadonlySet<string> = new Set([
  ...[
    'New_York', 'Detroit', 'Chicago', 'Menominee', 'Denver', 'Boise', 'Phoenix', 'Los_Angeles',
    'Anchorage', 'Juneau', 'Sitka', 'Metlakatla', 'Yakutat', 'Nome', 'Adak',
    'Kentucky/Louisville', 'Kentucky/Monticello',
    'Indiana/Indianapolis', 'Indiana/Vincennes', 'Indiana/Winamac', 'Indiana/Marengo',
    'Indiana/Petersburg', 'Indiana/Vevay', 'Indiana/Tell_City', 'Indiana/Knox',
    'North_Dakota/Center', 'North_Dakota/New_Salem', 'North_Dakota/Beulah',
    // Older names that browsers still report.
    'Indianapolis', 'Fort_Wayne', 'Knox_IN', 'Louisville', 'Shiprock', 'Atka',
  ].map((zone) => `America/${zone}`),
  ...[
    'Alaska', 'Aleutian', 'Arizona', 'Central', 'East-Indiana', 'Eastern', 'Hawaii',
    'Indiana-Starke', 'Michigan', 'Mountain', 'Pacific',
  ].map((zone) => `US/${zone}`),
  'Pacific/Honolulu',
  'Navajo',
]);

function readDeviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    return '';
  }
}

/** US English only for a browser preferring `en-US` on a device in a US time zone. */
export function detectEnglishVariant(
  navigatorLike: Pick<Navigator, 'languages' | 'language'> | undefined = typeof window === 'undefined'
    ? undefined
    : window.navigator,
  timeZone: string = readDeviceTimeZone(),
): EnglishVariant {
  const preferred = [...(navigatorLike?.languages ?? []), navigatorLike?.language ?? '']
    .find((tag) => normalizeLanguageTag(tag) !== null) ?? '';
  const isUsBrowser = preferred.replace(/_/g, '-').toLowerCase() === US_ENGLISH.toLowerCase();
  return isUsBrowser && US_TIME_ZONES.has(timeZone) ? US_ENGLISH : 'en-GB';
}

/** An explicit choice always wins; only the automatic setting looks at the device. */
export function resolveEnglishVariant(preference: LanguagePreference | null | undefined): EnglishVariant {
  if (preference && preference !== AUTO_LANGUAGE) {
    return preference === US_ENGLISH ? US_ENGLISH : 'en-GB';
  }
  return detectEnglishVariant();
}

let preferredVariant: EnglishVariant | null = null;

/** Apply the variant of the current preference and re-render when it differs. */
export function setEnglishVariant(variant: EnglishVariant): void {
  const previous = preferredVariant;
  preferredVariant = variant;
  if (previous !== null && previous !== variant && i18n.isInitialized) {
    // The language stays `en`, so i18next would not announce anything itself.
    i18n.emit('languageChanged', i18n.language);
  }
}

/** Forget the applied variant, so it is resolved anew (used between tests). */
export function resetEnglishVariant(): void {
  preferredVariant = null;
}

/** The variant dates are written in right now. */
export function getActiveEnglishVariant(): EnglishVariant {
  if (getRouteLanguage()) {
    return 'en-GB';
  }
  preferredVariant ??= resolveEnglishVariant(readStoredLanguagePreference());
  return preferredVariant;
}

/** Whether the interface in this UI language is English (US) right now. */
export function isUsEnglish(language: string): boolean {
  return normalizeLanguageTag(language) === 'en' && getActiveEnglishVariant() === US_ENGLISH;
}

/**
 * The UI language for date helpers, as a value that changes with the variant:
 * use it where memoised results contain formatted or parsed dates.
 */
export function useDateLanguage(): string {
  const { i18n: instance } = useTranslation();
  const language = instance.resolvedLanguage ?? instance.language;
  return isUsEnglish(language) ? US_ENGLISH : language;
}
