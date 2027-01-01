import { formatCalendarDate, getDateNotation, type DatePart } from '../../utils/dateFormat';

/** Separator shown in editable date inputs for a UI language. */
export const getDateInputSeparator = (language?: string): '.' | '-' | '/' => (
  getDateNotation(language).separator
);

const YEAR_LAST_TEXT = /^(\d{1,2})([./-])(\d{1,2})\2(\d{4})$/;
const YEAR_MONTH_DAY_TEXT = /^(\d{4})([./-])(\d{1,2})\2(\d{1,2})$/;

/** The local date of the parts, or null when no such day exists. */
const toExistingDate = (year: number, month: number, day: number): Date | null => {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
};

/**
 * Parses an editable date string for the given UI language. With the year last,
 * dots, dashes and slashes are accepted in every language, read as
 * day-month-year, in US English as month-day-year. A language that writes the
 * year first also accepts year-month-day.
 */
export const parseEditableDateText = (text: string, language?: string): Date | null => {
  const trimmed = text.trim();
  const { order } = getDateNotation(language);
  const yearLast = YEAR_LAST_TEXT.exec(trimmed);
  if (yearLast) {
    const [first, second, year] = [Number(yearLast[1]), Number(yearLast[3]), Number(yearLast[4])];
    return order[0] === 'month' ? toExistingDate(year, first, second) : toExistingDate(year, second, first);
  }
  if (order[0] !== 'year') return null;
  const yearFirst = YEAR_MONTH_DAY_TEXT.exec(trimmed);
  return yearFirst ? toExistingDate(Number(yearFirst[1]), Number(yearFirst[3]), Number(yearFirst[4])) : null;
};

/**
 * What the table's date editor takes of its column besides the text: cell
 * border, input start padding, calendar button and end padding. The editor of a
 * recorded date also stands inside the cell's own side padding.
 */
export const DATE_EDITOR_CHROME_WIDTH = 44;
export const ACTUAL_DATE_EDITOR_CHROME_WIDTH = DATE_EDITOR_CHROME_WIDTH + 18;

/** Placeholder of a date editor; `translated` is `common:dateFormatPlaceholder`. */
export const getDatePlaceholder = (translated: string, language?: string): string => (
  getDateNotation(language).placeholder ?? translated
);

/**
 * Formats a date with two-digit day and month in the order and separator of the
 * given UI language (always 10 characters).
 */
export const formatEditableDate = (
  value: Date | string | null | undefined,
  language?: string,
): string => formatCalendarDate(toGridDateValue(value, language), { language, padded: true });

export interface DateTextSegment {
  part: DatePart;
  start: number;
  end: number;
}

/**
 * Which part each run of digits in an editor's text is: a four-digit run says
 * where the year stands; while a year is still being typed, the notation does.
 */
export const getWrittenDateOrder = (runs: readonly string[], language?: string): readonly DatePart[] => {
  const { order } = getDateNotation(language);
  if (runs[0]?.length === 4) return ['year', 'month', 'day'];
  return order[0] === 'year' && runs.at(-1)?.length === 4 ? ['day', 'month', 'year'] : order;
};

/**
 * Where day, month and year stand in an editor's text, in the order they are
 * written there. Incomplete text gets the positions of the language's notation.
 */
export const getDateTextSegments = (text: string, language?: string): DateTextSegment[] => {
  const { order } = getDateNotation(language);
  const runs = [...text.matchAll(/\d+/g)];
  if (runs.length === 3) {
    return getWrittenDateOrder(runs.map((run) => run[0]), language).map((part, index) => ({
      part, start: runs[index].index, end: runs[index].index + runs[index][0].length,
    }));
  }
  let start = 0;
  return order.map((part) => {
    const segment = { part, start, end: start + (part === 'year' ? 4 : 2) };
    start = segment.end + 1;
    return segment;
  });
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
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (iso) {
    // `new Date` would roll a typed 31 February over into March.
    return toExistingDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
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
