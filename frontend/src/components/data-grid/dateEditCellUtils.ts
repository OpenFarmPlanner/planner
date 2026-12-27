import i18n from 'i18next';

const getBaseLanguage = (language?: string): string => {
  const raw = language ?? i18n.resolvedLanguage ?? i18n.language ?? 'de';
  return raw.toLowerCase().replace(/_/g, '-').split('-')[0];
};

/**
 * Separator shown in editable date inputs and placeholders for a UI language.
 * Matches the day-first numeric notation used across the supported locales.
 */
export const getDateInputSeparator = (language?: string): '.' | '-' | '/' => {
  const base = getBaseLanguage(language);
  if (base === 'nl') {
    return '-';
  }
  if (base === 'fr' || base === 'es' || base === 'it' || base === 'pt') {
    return '/';
  }
  return '.';
};

/**
 * Parses a day-first editable date string for the given UI language.
 * Dots and dashes are accepted in every language; slashes are accepted
 * everywhere except English, where M/D/Y vs D/M/Y is ambiguous.
 */
export const parseEditableDateText = (text: string, language?: string): Date | null => {
  const base = getBaseLanguage(language);
  const pattern = base === 'en'
    ? /^(\d{1,2})([.-])(\d{1,2})\2(\d{4})$/
    : /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/;
  const match = pattern.exec(text.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[3]);
  const year = Number(match[4]);
  const d = new Date(year, month - 1, day);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
};

/**
 * Formats a date as zero-padded `DD<sep>MM<sep>YYYY` (always 10 characters so
 * `DateEditCell` segment ranges stay aligned) for the given UI language.
 */
export const formatEditableDate = (
  value: Date | string | null | undefined,
  language?: string,
): string => {
  const d = toGridDateValue(value, language);
  if (!d) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const sep = getDateInputSeparator(language);
  return `${day}${sep}${month}${sep}${d.getFullYear()}`;
};

export const toIsoDateString = (value: unknown): string | null => {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  return null;
};

/**
 * Coerces anything a row can hold for a `type: 'date'` column into the `Date`
 * object MUI requires. Row state keeps dates as ISO strings (that is what the
 * API returns and what `mapToRow` stores), so every value entering the grid —
 * cell values via `valueGetter` and edit-state values alike — has to pass
 * through here. Unparseable input becomes `null` instead of an `Invalid Date`,
 * so a bad value renders as an empty cell rather than throwing.
 */
export const toGridDateValue = (value: unknown, language?: string): Date | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'number') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof value !== 'string') {
    return null;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const localDate = new Date(`${value}T00:00:00`);
    return Number.isNaN(localDate.getTime()) ? null : localDate;
  }
  const editableDate = parseEditableDateText(value, language);
  if (editableDate) {
    return editableDate;
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
};
