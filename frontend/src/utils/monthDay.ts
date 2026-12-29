import { formatDayMonth, getDateNotation } from './dateFormat';

// A leap year lets a recurring date represent February 29 without storing a year.
export const MONTH_DAY_REFERENCE_YEAR = 2000;

export function daysInMonth(month: number): number {
  return new Date(Date.UTC(MONTH_DAY_REFERENCE_YEAR, month, 0)).getUTCDate();
}

export function parseMonthDay(value: string): [month: number, day: number] | null {
  if (value.length !== 5 || !/^[0-9]{2}-[0-9]{2}$/.test(value)) return null;
  const [month, day] = value.split('-').map(Number);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(month) ? [month, day] : null;
}

export function toMonthDay(month: number, day: number): string {
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The yearless date of a date editor in the notation of a UI language: "01.04.", "01/04", "04-01". */
export function createMonthDayFormat(language?: string) {
  const notation = getDateNotation(language);
  const parts = notation.order.filter(part => part !== 'year');
  const separator = notation.separator.replace(/[.]/g, '\\$&');
  const suffix = notation.yearlessSuffix ? '\\.?' : '';
  const patterns = [new RegExp(`^${parts.map(part => `(?<${part}>[0-9]{1,2})`).join(separator)}${suffix}$`)];
  // A year-first language also reads day/month, as its date fields do.
  if (notation.order[0] === 'year') patterns.push(/^(?<day>[0-9]{1,2})\/(?<month>[0-9]{1,2})$/);
  const format = (month: number, day: number): string => formatDayMonth(month, day, { language, padded: true });

  return {
    example: format(4, 1),
    format,
    parse: (text: string): string | null => {
      if (!text.trim()) return '';
      const match = patterns.map(pattern => pattern.exec(text.trim())).find(Boolean);
      if (!match?.groups) return null;
      const value = toMonthDay(Number(match.groups.month), Number(match.groups.day));
      return parseMonthDay(value) ? value : null;
    },
  };
}
