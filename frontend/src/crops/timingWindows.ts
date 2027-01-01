/**
 * Timing windows of a crop (Anzucht, Direktsaat, Pflanzung, Ernte): display
 * text and resolution to real dates for the crop form, the detail view's year
 * bar and the planting-plan hints. The backend's
 * `farm/services/timing_windows.py` is the source of truth (import, planning
 * check, sowing-month filter); `tests/fixtures/timing_windows.json` pins both
 * sides to the same results. Rules: docs/timing-windows.md.
 */
import type {
  Crop,
  CropTimingWindow,
  CultivationEnvironment,
  CultivationType,
  TimingWindowDecade,
  TimingWindowKind,
  TimingWindowUnit,
} from '../api/types';
import { parseMonthDay } from '../utils/monthDay';
import { splitAnnualHarvestWindow } from './annualHarvestWindow';

export const TIMING_WINDOW_KINDS: readonly TimingWindowKind[] = [
  'pre_cultivation',
  'direct_sowing',
  'planting',
  'harvest',
];

export const SEASONAL_TIMING_WINDOW_KINDS: readonly TimingWindowKind[] = [
  'pre_cultivation',
  'direct_sowing',
  'planting',
];

export const HARVEST_TIMING_WINDOW_KINDS: readonly TimingWindowKind[] = ['harvest'];

export const TIMING_WINDOW_DECADES: readonly TimingWindowDecade[] = ['early', 'mid', 'late'];

/** The growing environments a window can be limited to, in display order (a parcel's values). */
export const TIMING_WINDOW_ENVIRONMENTS: readonly CultivationEnvironment[] = ['open_field', 'polytunnel', 'greenhouse'];

export const MAX_ISO_WEEK = 52;

const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

const DECADE_FIRST_DAY: Record<TimingWindowDecade, number> = { early: 1, mid: 11, late: 21 };
const DECADE_INDEX: Record<TimingWindowDecade, number> = { early: 1, mid: 2, late: 3 };

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** An inclusive date range as ISO `YYYY-MM-DD` strings. */
export type IsoDateRange = [string, string];

export function emptyTimingWindow(
  kind: TimingWindowKind,
  unit: TimingWindowUnit,
  environment: CultivationEnvironment | null = null,
): CropTimingWindow {
  return {
    kind,
    unit,
    start_month: null,
    start_decade: null,
    end_month: null,
    end_decade: null,
    start_week: null,
    end_week: null,
    environment,
  };
}

/** The window's growing environment; null for a general window, also when the field is missing. */
export function timingWindowEnvironment(window: Pick<CropTimingWindow, 'environment'>): CultivationEnvironment | null {
  return window.environment ?? null;
}

/**
 * The windows that apply in `environment`, in the given order: per kind the
 * windows limited to that environment when there are any, otherwise the
 * general ones. An unknown environment (null) uses only general windows.
 * Twin of `applicable_windows` in backend/farm/services/timing_windows.py.
 */
export function applicableTimingWindows<TWindow extends CropTimingWindow>(
  windows: readonly TWindow[],
  environment: CultivationEnvironment | null,
): TWindow[] {
  const specificKinds = new Set(
    environment === null ? [] : windows
      .filter((window) => timingWindowEnvironment(window) === environment)
      .map((window) => window.kind),
  );
  return windows.filter((window) => timingWindowEnvironment(window) === (
    specificKinds.has(window.kind) ? environment : null
  ));
}

/** Whether every field of the window's own unit is set (the form refuses to save otherwise). */
export function isTimingWindowComplete(window: CropTimingWindow): boolean {
  if (window.unit === 'iso_week') {
    return window.start_week !== null && window.end_week !== null;
  }
  return window.start_month !== null && window.start_decade !== null
    && window.end_month !== null && window.end_decade !== null;
}

/** Whether the start lies after the end, i.e. the window spans New Year. Incomplete windows never do. */
export function wrapsYearEnd(window: CropTimingWindow): boolean {
  if (!isTimingWindowComplete(window)) {
    return false;
  }
  if (window.unit === 'iso_week') {
    return (window.start_week as number) > (window.end_week as number);
  }
  const start = (window.start_month as number) * 10 + DECADE_INDEX[window.start_decade as TimingWindowDecade];
  const end = (window.end_month as number) * 10 + DECADE_INDEX[window.end_decade as TimingWindowDecade];
  return start > end;
}

// ---------------------------------------------------------------------------
// Resolution (UTC dates, so no time-zone shift changes a day)
// ---------------------------------------------------------------------------

const utcDate = (year: number, month: number, day: number): Date => new Date(Date.UTC(year, month - 1, day));

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

const toIso = (date: Date): string => date.toISOString().slice(0, 10);

/** Monday of ISO week `week` of ISO year `year` (4 January always lies in week 1). */
function isoWeekMonday(year: number, week: number): Date {
  const januaryFourth = utcDate(year, 1, 4);
  const weekday = januaryFourth.getUTCDay() || 7;
  return utcDate(year, 1, 4 - weekday + 1 + (week - 1) * 7);
}

function startIn(window: CropTimingWindow, year: number): Date {
  if (window.unit === 'iso_week') {
    return isoWeekMonday(year, window.start_week as number);
  }
  return utcDate(year, window.start_month as number, DECADE_FIRST_DAY[window.start_decade as TimingWindowDecade]);
}

function endIn(window: CropTimingWindow, year: number): Date {
  if (window.unit === 'iso_week') {
    const monday = isoWeekMonday(year, window.end_week as number);
    return utcDate(monday.getUTCFullYear(), monday.getUTCMonth() + 1, monday.getUTCDate() + 6);
  }
  const month = window.end_month as number;
  const decade = window.end_decade as TimingWindowDecade;
  const lastDay = decade === 'early' ? 10 : decade === 'mid' ? 20 : daysInMonth(year, month);
  return utcDate(year, month, lastDay);
}

/**
 * The date ranges the window stands for when checking a date in `year`: one
 * range, or two for a window across the year end (start in `year - 1` to end
 * in `year`, and start in `year` to end in `year + 1`). Empty when incomplete.
 */
export function resolveTimingWindow(window: CropTimingWindow, year: number): IsoDateRange[] {
  if (!isTimingWindowComplete(window)) {
    return [];
  }
  if (wrapsYearEnd(window)) {
    return [
      [toIso(startIn(window, year - 1)), toIso(endIn(window, year))],
      [toIso(startIn(window, year)), toIso(endIn(window, year + 1))],
    ];
  }
  return [[toIso(startIn(window, year)), toIso(endIn(window, year))]];
}

/** Whether the ISO date lies in the window, resolved in that date's year. */
export function timingWindowContains(window: CropTimingWindow, isoDate: string): boolean {
  const years = new Set([Number(isoDate.slice(0, 4))]);
  if (window.unit === 'iso_week') {
    years.add(isoWeekYear(isoDate));
  }
  return [...years].some((year) =>
    resolveTimingWindow(window, year).some(([start, end]) => start <= isoDate && isoDate <= end),
  );
}

/** The ISO week-numbering year of an ISO date (differs from the calendar year around New Year). */
function isoWeekYear(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  // The Thursday of the date's week lies in the ISO year.
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  return date.getUTCFullYear();
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Whether the window, resolved in `year`, shares a day with `month` (1-12) of `year`. */
export function timingWindowOverlapsMonth(window: CropTimingWindow, year: number, month: number): boolean {
  const monthStart = `${year}-${pad(month)}-01`;
  const monthEnd = `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`;
  return resolveTimingWindow(window, year).some(([start, end]) => start <= monthEnd && end >= monthStart);
}

/** The months (1-12) of `year` any of the windows overlaps, ascending. */
export function monthsCoveredByTimingWindows(windows: readonly CropTimingWindow[], year: number): number[] {
  return Array.from({ length: 12 }, (_, index) => index + 1)
    .filter((month) => windows.some((window) => timingWindowOverlapsMonth(window, year, month)));
}

export interface YearSegment {
  start: number;
  end: number;
}

/** Inclusive date ranges clipped to calendar year `year`, as fractions of the year (0 = 1 January). */
function rangesToYearSegments(ranges: readonly IsoDateRange[], year: number): YearSegment[] {
  const yearStart = Date.UTC(year, 0, 1);
  const yearLength = Date.UTC(year + 1, 0, 1) - yearStart;
  const dayLength = 24 * 60 * 60 * 1000;
  const firstDay = `${year}-01-01`;
  const lastDay = `${year}-12-31`;
  return ranges
    .filter(([start, end]) => end >= firstDay && start <= lastDay)
    .map(([start, end]) => ({
      start: (Date.parse(start < firstDay ? firstDay : start) - yearStart) / yearLength,
      end: (Date.parse(end > lastDay ? lastDay : end) + dayLength - yearStart) / yearLength,
    }));
}

/**
 * The parts of the windows that fall into calendar year `year`, as fractions
 * of the year (0 = 1 January, 1 = end of 31 December), for the detail view's
 * year bar. A window across the year end yields its January and its December part.
 */
export function timingWindowYearSegments(windows: readonly CropTimingWindow[], year: number): YearSegment[] {
  return rangesToYearSegments(windows.flatMap((window) => resolveTimingWindow(window, year)), year);
}

export interface CropDurations {
  /** By cultivation type: from the sowing in the bed, or from the planting (#3500). */
  growthDurationDays: Record<CultivationType, number | null | undefined>;
  harvestDurationDays: number | null | undefined;
  propagationDurationDays: number | null | undefined;
}

const shiftIsoDate = (isoDate: string, days: number): string => {
  const [year, month, day] = isoDate.split('-').map(Number);
  return toIso(utcDate(year, month, day + days));
};

const positiveDays = (value: number | null | undefined): number | null => (
  typeof value === 'number' && value > 0 ? value : null
);

/**
 * The calculated harvest of the detail view's "Ernte (berechnet)" lane, from
 * the effective sowing and transplanting windows and durations. Per window: start +
 * growth duration to end + growth duration + harvest duration, for Direktsaat
 * and Pflanzung windows, each with the duration of its cultivation type; Anzucht windows count, plus the propagation duration,
 * only when the crop has no Pflanzung windows. Without a growth duration there
 * is no lane; without a harvest duration it shows the harvest start only.
 * Windows are resolved like the other lanes, in the previous and the given
 * year, so a harvest reaching into `year` from last year's sowing shows too.
 */
export function computedHarvestYearSegments(
  windows: readonly CropTimingWindow[],
  durations: CropDurations,
  year: number,
): YearSegment[] {
  const harvest = positiveDays(durations.harvestDurationDays) ?? 0;
  const hasPlantingWindows = windowsOfKind(windows, 'planting').length > 0;
  const sources: Array<{ window: CropTimingWindow; offset: number }> = windows.flatMap((window) => {
    const growth = positiveDays(
      durations.growthDurationDays[window.kind === 'direct_sowing' ? 'direct_sowing' : 'pre_cultivation'],
    );
    if (growth === null) return [];
    if (window.kind === 'direct_sowing' || window.kind === 'planting') {
      return [{ window, offset: growth }];
    }
    const propagation = positiveDays(durations.propagationDurationDays);
    if (window.kind === 'pre_cultivation' && !hasPlantingWindows && propagation !== null) {
      return [{ window, offset: growth + propagation }];
    }
    return [];
  });
  const ranges: IsoDateRange[] = sources.flatMap(({ window, offset }) => (
    [year - 1, year].flatMap((resolveYear) => resolveTimingWindow(window, resolveYear))
      .map(([start, end]): IsoDateRange => [shiftIsoDate(start, offset), shiftIsoDate(end, offset + harvest)])
  ));
  return rangesToYearSegments(ranges, year);
}

const monthDayInYear = (year: number, [month, day]: [number, number]): string => (
  toIso(utcDate(year, month, Math.min(day, daysInMonth(year, month))))
);

/**
 * The parts of a perennial's annual harvest window (`MM-DD/MM-DD`) that fall
 * into calendar year `year`, as fractions of the year for the year bar. A
 * window across the year end yields its January and its December part; Feb 29
 * clamps to Feb 28 in non-leap years. Invalid or incomplete values yield [].
 */
export function annualHarvestYearSegments(value: string | null | undefined, year: number): YearSegment[] {
  const [start, end] = splitAnnualHarvestWindow((value ?? '').trim());
  const startDate = parseMonthDay(start);
  const endDate = parseMonthDay(end);
  if (!startDate || !endDate) {
    return [];
  }
  const ranges: IsoDateRange[] = start > end
    ? [
        [monthDayInYear(year - 1, startDate), monthDayInYear(year, endDate)],
        [monthDayInYear(year, startDate), monthDayInYear(year + 1, endDate)],
      ]
    : [[monthDayInYear(year, startDate), monthDayInYear(year, endDate)]];
  return rangesToYearSegments(ranges, year);
}

// ---------------------------------------------------------------------------
// Canonical text
// ---------------------------------------------------------------------------

const monthName = (month: number, t: Translate): string => t(`common:months.${MONTH_KEYS[month - 1]}`);

/** The label of a growing environment, as on parcels. */
export function timingWindowEnvironmentLabel(environment: CultivationEnvironment, t: Translate): string {
  return t(`hierarchy:siteConditions.values.cultivation_environment.${environment}`);
}

/**
 * The canonical text of one window, e.g. "Anfang März bis Mitte Mai", "März",
 * "KW 10 bis 14", "Folientunnel: März bis April". The same text the
 * spreadsheet export writes and the import reads back. Pass a translator that
 * resolves `common:`, `crops:` and `hierarchy:` keys. `withEnvironment: false`
 * leaves out the environment for places that show it separately.
 */
export function formatTimingWindow(
  window: CropTimingWindow,
  t: Translate,
  { withEnvironment = true }: { withEnvironment?: boolean } = {},
): string {
  const range = formatTimingWindowRange(window, t);
  const environment = timingWindowEnvironment(window);
  if (!range || !withEnvironment || environment === null) {
    return range;
  }
  return t('crops:timingWindows.text.withEnvironment', {
    environment: timingWindowEnvironmentLabel(environment, t), window: range,
  });
}

function formatTimingWindowRange(window: CropTimingWindow, t: Translate): string {
  if (!isTimingWindowComplete(window)) {
    return '';
  }
  if (window.unit === 'iso_week') {
    if (window.start_week === window.end_week) {
      return t('crops:timingWindows.text.week', { week: window.start_week });
    }
    return t('crops:timingWindows.text.weekRange', { start: window.start_week, end: window.end_week });
  }
  const startMonth = monthName(window.start_month as number, t);
  const endMonth = monthName(window.end_month as number, t);
  if (window.start_decade === 'early' && window.end_decade === 'late') {
    if (window.start_month === window.end_month) {
      return startMonth;
    }
    return t('crops:timingWindows.text.range', { start: startMonth, end: endMonth });
  }
  const startText = t(`crops:timingWindows.text.decadeMonth.${window.start_decade}`, { month: startMonth });
  if (window.start_month === window.end_month && window.start_decade === window.end_decade) {
    return startText;
  }
  const endText = t(`crops:timingWindows.text.decadeMonth.${window.end_decade}`, { month: endMonth });
  return t('crops:timingWindows.text.range', { start: startText, end: endText });
}

/** Several windows of one kind, joined with "; ". */
export function formatTimingWindows(
  windows: readonly CropTimingWindow[],
  t: Translate,
  options?: { withEnvironment?: boolean },
): string {
  return windows
    .map((window) => formatTimingWindow(window, t, options))
    .filter((text) => text.length > 0)
    .join('; ');
}

/**
 * The crop list's "Aussaat möglich im Monat" filter: whether an effective
 * Anzucht or Direktsaat window overlaps the month ('1'-'12'; '' matches every
 * crop). The months come from the backend, which resolves week windows in the
 * current year: `sowing_months` for any environment, or for one environment
 * the months its windows (falling back to the general ones per kind) cover.
 */
export function canBeSownInMonth(
  crop: Pick<Crop, 'sowing_months' | 'sowing_months_by_environment'>,
  month: string,
  environment: CultivationEnvironment | '' = '',
): boolean {
  if (!month) {
    return true;
  }
  const months = environment
    ? crop.sowing_months_by_environment?.[environment] ?? []
    : crop.sowing_months ?? [];
  return months.includes(Number(month));
}

export function windowsOfKind<TWindow extends CropTimingWindow>(
  windows: readonly TWindow[] | null | undefined,
  kind: TimingWindowKind,
): TWindow[] {
  return (windows ?? []).filter((window) => window.kind === kind);
}

/** A kind together with general (null) or one growing environment: the unit a Sorte inherits or overrides. */
export interface TimingWindowGroup {
  kind: TimingWindowKind;
  environment: CultivationEnvironment | null;
}

/** Every group in display order: per kind the general windows, then each environment. */
export const TIMING_WINDOW_GROUPS: readonly TimingWindowGroup[] = TIMING_WINDOW_KINDS.flatMap((kind) => [
  { kind, environment: null },
  ...TIMING_WINDOW_ENVIRONMENTS.map((environment) => ({ kind, environment })),
]);

export function windowsOfGroup<TWindow extends CropTimingWindow>(
  windows: readonly TWindow[] | null | undefined,
  group: TimingWindowGroup,
): TWindow[] {
  return windowsOfKind(windows, group.kind)
    .filter((window) => timingWindowEnvironment(window) === group.environment);
}

/** The windows per environment, general first; only environments that have windows. */
export function timingWindowEnvironmentGroups<TWindow extends CropTimingWindow>(
  windows: readonly TWindow[],
): Array<{ environment: CultivationEnvironment | null; windows: TWindow[] }> {
  return [null, ...TIMING_WINDOW_ENVIRONMENTS]
    .map((environment) => ({
      environment,
      windows: windows.filter((window) => timingWindowEnvironment(window) === environment),
    }))
    .filter((group) => group.windows.length > 0);
}

/** One environment's windows on one line: "März bis April; Mai" or "Folientunnel: Februar; Oktober". */
export function formatTimingWindowEnvironmentGroup(
  environment: CultivationEnvironment | null,
  windows: readonly CropTimingWindow[],
  t: Translate,
): string {
  const text = formatTimingWindows(windows, t, { withEnvironment: false });
  if (environment === null || !text) {
    return text;
  }
  return t('crops:timingWindows.text.withEnvironment', {
    environment: timingWindowEnvironmentLabel(environment, t), window: text,
  });
}

/** Grouped by kind, then general before each environment, keeping the order within (backend `sort_windows`). */
export function sortTimingWindows<TWindow extends CropTimingWindow>(windows: readonly TWindow[]): TWindow[] {
  return TIMING_WINDOW_GROUPS.flatMap((group) => windowsOfGroup(windows, group));
}

/**
 * The windows a plan with a growing method uses, before environment
 * applicability (#2912): per kind the method's windows when it has any of that
 * kind, in every environment, otherwise the crop's effective ones.
 * Mirrors `method_timing_windows` in backend/farm/services/timing_windows.py.
 */
export function methodTimingWindows<TWindow extends CropTimingWindow>(
  cropWindows: readonly TWindow[],
  methodWindows: readonly TWindow[],
): TWindow[] {
  const methodKinds = new Set(methodWindows.map((window) => window.kind));
  return sortTimingWindows([
    ...cropWindows.filter((window) => !methodKinds.has(window.kind)),
    ...methodWindows,
  ]);
}

/** The window fields the API accepts, without read-only extras such as `inherited`. */
export function toTimingWindowPayload(window: CropTimingWindow): CropTimingWindow {
  return {
    kind: window.kind,
    unit: window.unit,
    start_month: window.start_month,
    start_decade: window.start_decade,
    end_month: window.end_month,
    end_decade: window.end_decade,
    start_week: window.start_week,
    end_week: window.end_week,
    environment: timingWindowEnvironment(window),
  };
}
