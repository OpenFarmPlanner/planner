/**
 * British and US English: detection, the stored choice, the three tag
 * normalizers and the date notation of each variant (docs/i18n.md).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMonthDayFormat } from '../utils/monthDay';
import {
  formatEditableDate,
  getDatePlaceholder,
  getDateTextSegments,
  parseEditableDateText,
  toIsoDateString,
} from '../components/data-grid/dateEditCellUtils';
import i18n from '../i18n/config';
import {
  detectEnglishVariant,
  getActiveEnglishVariant,
  resetEnglishVariant,
  resolveEnglishVariant,
  setEnglishVariant,
  useDateLanguage,
} from '../i18n/englishVariant';
import {
  LANGUAGE_OPTIONS,
  LANGUAGE_STORAGE_KEY,
  getAccountLanguageParam,
  normalizeLanguagePreference,
  normalizeLanguageTag,
  readStoredLanguagePreference,
  resolveLanguage,
  writeStoredLanguagePreference,
} from '../i18n/languages';
import { setCurrentRoute } from '../i18n/routeLanguage';
import { buildDateSearchTexts } from '../pages/plantingPlanSearch';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { formatCalendarDate, formatDateTime, formatDayMonth } from '../utils/dateFormat';

function navigatorWith(languages: string[]): Pick<Navigator, 'languages' | 'language'> {
  return { languages, language: languages[0] ?? '' } as Pick<Navigator, 'languages' | 'language'>;
}

afterEach(() => {
  setCurrentRoute(null);
  window.localStorage.removeItem(LANGUAGE_STORAGE_KEY);
  resetEnglishVariant();
  vi.restoreAllMocks();
});

describe('detectEnglishVariant', () => {
  it.each([
    ['en-US', 'America/New_York'],
    ['en-US', 'America/Los_Angeles'],
    ['en-US', 'America/Anchorage'],
    ['en-US', 'Pacific/Honolulu'],
    ['en-US', 'America/Indiana/Knox'],
    ['en-US', 'America/Indianapolis'],
    ['en-US', 'America/Kentucky/Monticello'],
    ['en-US', 'America/North_Dakota/Beulah'],
    ['en_us', 'America/Chicago'],
  ])('chooses US English for %s in %s', (language, timeZone) => {
    expect(detectEnglishVariant(navigatorWith([language]), timeZone)).toBe('en-US');
  });

  it.each([
    ['en-US', 'Europe/Vienna'],
    ['en-US', 'America/Toronto'],
    ['en-US', 'America/Mexico_City'],
    ['en-US', 'America/Sao_Paulo'],
    ['en-US', 'UTC'],
    ['en-US', ''],
    ['en-GB', 'America/New_York'],
    ['en-CA', 'America/New_York'],
    ['en-AU', 'America/New_York'],
    ['en', 'America/New_York'],
  ])('chooses British English for %s in "%s"', (language, timeZone) => {
    expect(detectEnglishVariant(navigatorWith([language]), timeZone)).toBe('en-GB');
  });

  it('goes by the first supported browser language only', () => {
    expect(detectEnglishVariant(navigatorWith(['ja-JP', 'en-US']), 'America/Denver')).toBe('en-US');
    expect(detectEnglishVariant(navigatorWith(['en-GB', 'en-US']), 'America/Denver')).toBe('en-GB');
  });

  it('never overrides an explicit choice', () => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['en-US']);
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue(
      { timeZone: 'America/New_York' } as Intl.ResolvedDateTimeFormatOptions,
    );
    expect(resolveEnglishVariant('auto')).toBe('en-US');
    expect(resolveEnglishVariant(null)).toBe('en-US');
    expect(resolveEnglishVariant('en')).toBe('en-GB');
    expect(resolveEnglishVariant('en-US')).toBe('en-US');
  });
});

describe('the US English choice', () => {
  it('is one of the offered languages, below British English', () => {
    expect(LANGUAGE_OPTIONS.map(({ label }) => label).slice(0, 4))
      .toEqual(['Deutsch', 'English (UK)', 'English (US)', 'Français']);
  });

  it('keeps the variant only as a preference, never as a language', () => {
    expect(normalizeLanguageTag('en-US')).toBe('en');
    for (const value of ['en-US', 'en-us', 'en_US']) expect(normalizeLanguagePreference(value)).toBe('en-US');
    expect(normalizeLanguagePreference('en')).toBe('en');
    expect(normalizeLanguagePreference('en-GB')).toBe('en');
    expect(resolveLanguage('en-US', 'de')).toBe('en');
    writeStoredLanguagePreference('en-US');
    expect(readStoredLanguagePreference()).toBe('en-US');
  });

  it('is reduced to en by the preboot resolver in index.html, which sets <html lang="en">', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const script = [...new DOMParser().parseFromString(html, 'text/html').scripts]
      .map((element) => element.text).find((body) => body.includes('ui.language'))!;
    for (const stored of ['en-US', 'auto', 'en']) {
      const root = { lang: '', dataset: {}, classList: { add: () => undefined }, getAttribute: () => null };
      const documentStub = { documentElement: root };
      const windowStub = { localStorage: { getItem: () => stored }, location: { pathname: '/app' } };
      new Function('window', 'document', 'navigator', script)(
        windowStub, documentStub, navigatorWith(['en-US']),
      );
      expect(documentStub.documentElement.lang).toBe('en');
    }
  });

  it.each([
    ['en-US', ['en-US'], 'en-US'],
    ['en', ['en-US'], 'en'],
    [null, ['en-US'], 'auto'],
    ['auto', ['en-GB'], 'auto'],
    [null, ['de-AT'], 'en'],
  ] as const)('sends stored %s with browser %j as "%s" for a new account', (stored, languages, sent) => {
    vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue([...languages]);
    if (stored) writeStoredLanguagePreference(stored);
    expect(getAccountLanguageParam('en')).toBe(sent);
  });

  it('leaves the language a new account stores for other languages alone', () => {
    expect(getAccountLanguageParam('de')).toBe('de');
  });
});

describe('dates per variant', () => {
  const firstOfApril = '2026-04-01';

  it('writes British English day first', async () => {
    await i18n.changeLanguage('en');
    setEnglishVariant('en-GB');
    expect(formatCalendarDate(firstOfApril)).toBe('01/04/2026');
    expect(formatEditableDate(firstOfApril)).toBe('01/04/2026');
    expect(formatDayMonth(4, 1)).toBe('01/04');
    expect(getDatePlaceholder('DD/MM/YYYY')).toBe('DD/MM/YYYY');
    expect(toIsoDateString(parseEditableDateText('4/1/2026'))).toBe('2026-01-04');
  });

  it('writes US English month first, with two digits in editors', async () => {
    await i18n.changeLanguage('en');
    setEnglishVariant('en-US');
    for (const language of [undefined, 'en', 'en-US']) {
      expect(formatCalendarDate(firstOfApril, { language })).toBe('4/1/2026');
    }
    expect(formatEditableDate(firstOfApril)).toBe('04/01/2026');
    expect(formatDayMonth(4, 1)).toBe('4/1');
    expect(getDatePlaceholder('DD/MM/YYYY')).toBe('MM/DD/YYYY');
    expect(createMonthDayFormat().example).toBe('04/01');
    expect(createMonthDayFormat().parse('4/1')).toBe('04-01');
    expect(getDateTextSegments('04/01/2026').map(({ part }) => part)).toEqual(['month', 'day', 'year']);
    expect(getDateTextSegments('').map(({ part }) => part)).toEqual(['month', 'day', 'year']);
  });

  it('reads every separator as month, day, year and rejects impossible dates', async () => {
    await i18n.changeLanguage('en');
    setEnglishVariant('en-US');
    for (const text of ['4/1/2026', '04/01/2026', '4.1.2026', '4-1-2026']) {
      expect(toIsoDateString(parseEditableDateText(text))).toBe('2026-04-01');
    }
    for (const text of ['13/1/2026', '2/30/2026', '4/1/26', '2026-04-01']) {
      expect(parseEditableDateText(text)).toBeNull();
    }
  });

  it('finds a planting date in the way it is shown', async () => {
    await i18n.changeLanguage('en');
    setEnglishVariant('en-US');
    expect(buildDateSearchTexts(firstOfApril)).toEqual(expect.arrayContaining(['4/1/2026', '04/01/2026']));
  });

  it('keeps numbers and the time of day identical', async () => {
    await i18n.changeLanguage('en');
    const moment = new Date(2026, 3, 1, 14, 5);
    setEnglishVariant('en-GB');
    const british = formatDateTime(moment);
    const britishNumber = formatLocalizedNumber(1234.5, resolveLocaleFromLanguage('en'));
    setEnglishVariant('en-US');
    expect(formatDateTime(moment)).toBe(british.replace('01/04/2026', '4/1/2026'));
    expect(formatLocalizedNumber(1234.5, resolveLocaleFromLanguage('en-US'))).toBe(britishNumber);
  });

  it('leaves other languages and public pages untouched', () => {
    setEnglishVariant('en-US');
    expect(formatCalendarDate(firstOfApril, { language: 'de' })).toBe('1.4.2026');
    setCurrentRoute('/en/about');
    expect(getActiveEnglishVariant()).toBe('en-GB');
    expect(formatCalendarDate(firstOfApril, { language: 'en' })).toBe('01/04/2026');
  });

  it('re-renders memoised dates when only the variant changes', async () => {
    await i18n.changeLanguage('en');
    setEnglishVariant('en-GB');
    function Probe() {
      return <p>{useDateLanguage()}</p>;
    }
    render(<Probe />);
    expect(screen.getByText('en')).toBeInTheDocument();
    act(() => setEnglishVariant('en-US'));
    expect(screen.getByText('en-US')).toBeInTheDocument();
  });
});
