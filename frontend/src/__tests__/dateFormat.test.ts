import { describe, expect, it } from 'vitest';
import { getDateTextSegments } from '../components/data-grid/dateEditCellUtils';
import i18n from '../i18n/config';
import {
  formatCalendarDate,
  formatCalendarRange,
  formatDateTime,
  formatDayMonth,
  TIME_WITH_SECONDS,
} from '../utils/dateFormat';

describe('calendar date notation', () => {
  it.each([
    ['de', '1.4.2026', '01.04.2026', '1.4.', '01.04.26'],
    ['en', '01/04/2026', '01/04/2026', '01/04', '01/04/26'],
    ['fr', '01/04/2026', '01/04/2026', '01/04', '01/04/26'],
    ['es', '1/4/2026', '01/04/2026', '1/4', '01/04/26'],
    ['it', '01/04/2026', '01/04/2026', '01/04', '01/04/26'],
    ['pt', '01/04/2026', '01/04/2026', '01/04', '01/04/26'],
    ['nl', '1-4-2026', '01-04-2026', '1-4', '01-04-26'],
    ['sv', '2026-04-01', '2026-04-01', '04-01', '26-04-01'],
  ])('writes 1 April in %s', (language, shown, padded, yearless, compact) => {
    expect(formatCalendarDate('2026-04-01', { language })).toBe(shown);
    expect(formatCalendarDate(new Date(2026, 3, 1), { language })).toBe(shown);
    expect(formatCalendarDate('2026-04-01', { language, padded: true })).toBe(padded);
    expect(formatCalendarDate('2026-04-01', { language, compact: true })).toBe(compact);
    expect(formatDayMonth(4, 1, { language })).toBe(yearless);
  });

  it.each([
    ['de', '1.4.2026 – 12.5.2026'],
    ['en', '01/04/2026 – 12/05/2026'],
    ['fr', '01/04/2026 – 12/05/2026'],
    ['es', '1/4/2026 – 12/5/2026'],
    ['it', '01/04/2026 – 12/05/2026'],
    ['pt', '01/04/2026 – 12/05/2026'],
    ['nl', '1-4-2026 – 12-5-2026'],
    ['sv', '2026-04-01 – 2026-05-12'],
  ])('writes a range in %s, one date for a single day', (language, expected) => {
    expect(formatCalendarRange('2026-04-01', '2026-05-12', { language })).toBe(expected);
    expect(formatCalendarRange('2026-04-01', '2026-04-01', { language }))
      .toBe(formatCalendarDate('2026-04-01', { language }));
  });

  it.each([
    ['de', '1.4.2026', /15:05$/, /15:05:09$/],
    ['en', '01/04/2026', /3:05\sPM$/, /3:05:09\sPM$/],
    ['fr', '01/04/2026', /15:05$/, /15:05:09$/],
    ['es', '1/4/2026', /15:05$/, /15:05:09$/],
    ['it', '01/04/2026', /15:05$/, /15:05:09$/],
    ['pt', '01/04/2026', /15:05$/, /15:05:09$/],
    ['nl', '1-4-2026', /15:05$/, /15:05:09$/],
    ['sv', '2026-04-01', /15:05$/, /15:05:09$/],
  ])('writes the same date before the time in %s', (language, date, minute, second) => {
    const moment = new Date(2026, 3, 1, 15, 5, 9);
    expect(formatDateTime(moment, undefined, { language }).startsWith(date)).toBe(true);
    expect(formatDateTime(moment, undefined, { language })).toMatch(minute);
    expect(formatDateTime(moment, TIME_WITH_SECONDS, { language })).toMatch(second);
  });

  it.each([
    ['de', '1.4.2026, 09:05', '1.4.2026, 09:05:07'],
    ['en', '01/04/2026, 9:05 AM', '01/04/2026, 9:05:07 AM'],
    ['sv', '2026-04-01 09:05', '2026-04-01 09:05:07'],
  ])('keeps the time of day of the locale in %s', (language, minute, second) => {
    const moment = new Date(2026, 3, 1, 9, 5, 7);
    const plain = (text: string) => text.replace(/\s/g, ' ');
    expect(plain(formatDateTime(moment, undefined, { language }))).toBe(minute);
    expect(plain(formatDateTime(moment, TIME_WITH_SECONDS, { language }))).toBe(second);
  });

  it('follows the active UI language, not the browser', async () => {
    await i18n.changeLanguage('nl');
    expect(formatCalendarDate('2026-04-01')).toBe('1-4-2026');
  });

  it('reads a date-only string as the calendar day and a timestamp in the asked time zone', () => {
    expect(formatCalendarDate('2026-04-01', { language: 'de', timeZone: 'UTC' })).toBe('1.4.2026');
    expect(formatCalendarDate('2026-04-01T23:30:00Z', { language: 'de', timeZone: 'UTC' })).toBe('1.4.2026');
  });

  it('is empty without a readable date', () => {
    expect(formatCalendarDate(null)).toBe('');
    expect(formatCalendarDate('soon')).toBe('');
    expect(formatDateTime('soon')).toBe('');
  });
});

describe('date editor segments', () => {
  const ranges = (text: string, language: string) => (
    getDateTextSegments(text, language).map(({ part, start, end }) => [part, start, end])
  );

  it.each(['de', 'en', 'fr', 'es', 'it', 'pt', 'nl'])('are day, month, year in %s', (language) => {
    expect(ranges('01/04/2026', language)).toEqual([['day', 0, 2], ['month', 3, 5], ['year', 6, 10]]);
  });

  it('follow the order of the text in Swedish', () => {
    expect(ranges('2026-04-01', 'sv')).toEqual([['year', 0, 4], ['month', 5, 7], ['day', 8, 10]]);
    expect(ranges('', 'sv')).toEqual([['year', 0, 4], ['month', 5, 7], ['day', 8, 10]]);
    expect(ranges('1.4.2026', 'sv')).toEqual([['day', 0, 1], ['month', 2, 3], ['year', 4, 8]]);
  });
});
