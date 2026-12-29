import { formatDayMonth } from '../utils/dateFormat';
import { parseMonthDay } from '../utils/monthDay';

// Invalid text stays in the date field. Mark its endpoint in the form draft so
// the existing validation, dirty tracking and save paths all see the edit.
export const INVALID_HARVEST_DATE_DRAFT = '?';

export function splitAnnualHarvestWindow(value: string): [start: string, end: string] {
  const separator = value.indexOf('/');
  return separator < 0 ? [value, ''] : [value.slice(0, separator), value.slice(separator + 1)];
}

export function formatAnnualHarvestWindow(value: string, language?: string): string {
  const [start, end] = splitAnnualHarvestWindow(value);
  const startDate = parseMonthDay(start);
  const endDate = parseMonthDay(end);
  if (!startDate || !endDate) return value;
  return `${formatDayMonth(...startDate, { language })} – ${formatDayMonth(...endDate, { language })}`;
}
