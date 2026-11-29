/**
 * The manual start of a season that bridges a gap or overlap (#1728): a
 * month by default, an exact date as the exception. Both values are kept, so
 * switching between them loses nothing.
 */
export interface ManualSeasonStart {
  year: string;
  month: number;
  exact: boolean;
  exactDate: string;
}

export const isValidStartYear = (year: string): boolean =>
  /^\d{1,4}$/.test(year) && Number(year) >= 1 && Number(year) <= 9998;

/**
 * Starts on the seamless date's month when it is a first of month. A seamless
 * date inside a month stays exact instead of being rounded into a gap or an
 * overlap; the month alternative is then the following month.
 */
export function defaultManualSeasonStart(seamlessDate: string): ManualSeasonStart {
  const [year, month, day] = seamlessDate.split('-').map(Number);
  if (day === 1) return { year: String(year), month, exact: false, exactDate: seamlessDate };
  return {
    year: String(month === 12 ? year + 1 : year), month: month === 12 ? 1 : month + 1,
    exact: true, exactDate: seamlessDate,
  };
}

/** The ISO start date the choice stands for, or '' while it is incomplete. */
export function manualSeasonStartDate(start: ManualSeasonStart | null): string {
  if (!start) return '';
  if (start.exact) return start.exactDate;
  if (!isValidStartYear(start.year)) return '';
  return `${start.year.padStart(4, '0')}-${String(start.month).padStart(2, '0')}-01`;
}
