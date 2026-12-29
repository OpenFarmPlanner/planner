/**
 * The one place that writes a calendar date as text (docs/i18n.md,
 * "Formatting"): numbers only, in the notation of the UI language, never of the
 * browser. Numbers and currencies are not formatted here.
 */
import i18n from 'i18next';
import { getActiveEnglishVariant } from '../i18n/englishVariant';
import { FALLBACK_LANGUAGE, US_ENGLISH, normalizeLanguageTag, type SupportedLanguage } from '../i18n/languages';
import { resolveLocaleFromLanguage } from './numberLocalization';

export type DatePart = 'day' | 'month' | 'year';

export interface DateNotation {
  /** Order of the three parts; a date without a year keeps the order of day and month. */
  order: readonly DatePart[];
  separator: '.' | '/' | '-';
  /** Whether shown dates write day and month with two digits. Date editors always do. */
  padded: boolean;
  /** German ends a date without a year with a dot ("1.4."). */
  yearlessSuffix?: '.';
  /** Placeholder of date editors where the translated one of the language does not fit. */
  placeholder?: string;
}

const DAY_MONTH_YEAR: readonly DatePart[] = ['day', 'month', 'year'];
const YEAR_MONTH_DAY: readonly DatePart[] = ['year', 'month', 'day'];

const DATE_NOTATIONS: Record<SupportedLanguage, DateNotation> = {
  de: { order: DAY_MONTH_YEAR, separator: '.', padded: false, yearlessSuffix: '.' },
  en: { order: DAY_MONTH_YEAR, separator: '/', padded: true },
  fr: { order: DAY_MONTH_YEAR, separator: '/', padded: true },
  es: { order: DAY_MONTH_YEAR, separator: '/', padded: false },
  it: { order: DAY_MONTH_YEAR, separator: '/', padded: true },
  pt: { order: DAY_MONTH_YEAR, separator: '/', padded: true },
  nl: { order: DAY_MONTH_YEAR, separator: '-', padded: false },
  sv: { order: YEAR_MONTH_DAY, separator: '-', padded: true },
};

/** The same English texts as `en`, with the month first. */
const US_DATE_NOTATION: DateNotation = {
  order: ['month', 'day', 'year'], separator: '/', padded: false, placeholder: 'MM/DD/YYYY',
};

/**
 * `language` is a UI language or a tag of one; the active UI language by
 * default. British or US English is never taken from the tag but from the
 * user's variant (`i18n/englishVariant.ts`).
 */
export function getDateNotation(
  language: string | undefined = i18n.resolvedLanguage ?? i18n.language,
): DateNotation {
  const code = normalizeLanguageTag(language) ?? FALLBACK_LANGUAGE;
  return code === 'en' && getActiveEnglishVariant() === US_ENGLISH ? US_DATE_NOTATION : DATE_NOTATIONS[code];
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Joins day, month and, when given, year in the order and separator of a notation. */
function writeDate(
  values: { day: number; month: number; year?: string },
  notation: DateNotation,
  padded: boolean,
): string {
  const text = (value: number): string => (padded ? pad(value) : String(value));
  const parts = { day: text(values.day), month: text(values.month), year: values.year };
  return notation.order.map((part) => parts[part]).filter(Boolean).join(notation.separator);
}

interface CalendarDay {
  year: number;
  month: number;
  day: number;
}

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A `YYYY-MM-DD` string is a calendar date and is never shifted by a time zone. */
function readCalendarDay(value: Date | string, timeZone?: 'UTC'): CalendarDay | null {
  const iso = typeof value === 'string' ? ISO_DATE_PATTERN.exec(value) : null;
  if (iso) return { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) };
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return timeZone === 'UTC'
    ? { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
    : { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
}

export interface DateFormatOptions {
  language?: string;
  /** Read a `Date` or a timestamp in UTC instead of local time. */
  timeZone?: 'UTC';
  /** Two digits each for day, month and year, for labels without room. */
  compact?: boolean;
  /** Two-digit day and month in every language, as date editors write them. */
  padded?: boolean;
}

/** A date in numbers, e.g. "1.4.2026"; empty for a missing or unreadable value. */
export function formatCalendarDate(
  value: Date | string | null | undefined,
  { language, timeZone, compact = false, padded = false }: DateFormatOptions = {},
): string {
  const date = value ? readCalendarDay(value, timeZone) : null;
  if (!date) return '';
  const notation = getDateNotation(language);
  const year = compact ? pad(date.year % 100) : String(date.year);
  return writeDate({ ...date, year }, notation, padded || compact || notation.padded);
}

/** Both ends of a date range, or one date when they are the same day. */
export function formatCalendarRange(
  start: Date | string,
  end: Date | string,
  options?: DateFormatOptions,
): string {
  const first = formatCalendarDate(start, options);
  const last = formatCalendarDate(end, options);
  return first === last ? first : `${first} – ${last}`;
}

/** A date without a year, e.g. "1.4." in German and "04-01" in Swedish. */
export function formatDayMonth(
  month: number,
  day: number,
  { language, padded = false }: Pick<DateFormatOptions, 'language' | 'padded'> = {},
): string {
  const notation = getDateNotation(language);
  return writeDate({ day, month }, notation, padded || notation.padded) + (notation.yearlessSuffix ?? '');
}

const SHORT_TIME: Intl.DateTimeFormatOptions = { timeStyle: 'short' };
export const TIME_WITH_SECONDS: Intl.DateTimeFormatOptions = { timeStyle: 'medium' };

const isDatePart = (part: Intl.DateTimeFormatPart): boolean => (
  part.type === 'day' || part.type === 'month' || part.type === 'year'
);

/** A moment in local time: the date as everywhere else, then the time of the locale. */
export function formatDateTime(
  value: Date | string,
  time: Intl.DateTimeFormatOptions = SHORT_TIME,
  { language = i18n.resolvedLanguage ?? i18n.language }: Pick<DateFormatOptions, 'language'> = {},
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  // The date written here only marks where ours goes; `timeStyle` cannot be combined with single date fields.
  const marker: Intl.DateTimeFormatOptions = time.timeStyle
    ? { dateStyle: 'short' }
    : { year: 'numeric', month: '2-digit', day: '2-digit' };
  const parts = new Intl.DateTimeFormat(resolveLocaleFromLanguage(language), { ...marker, ...time }).formatToParts(date);
  const first = parts.findIndex(isDatePart);
  const last = parts.length - 1 - [...parts].reverse().findIndex(isDatePart);
  const text = (from: number, to: number): string => parts.slice(from, to).map((part) => part.value).join('');
  return `${text(0, first)}${formatCalendarDate(date, { language })}${text(last + 1, parts.length)}`;
}
