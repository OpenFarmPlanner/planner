import { type YieldCalendarWeek } from "../api/api";
import { formatLocalizedNumber } from "../utils/numberLocalization";

export type ChartPeriod = "week" | "month";

/** Sentinel filter value representing "all crops" in the yield overview. */
export const ALL_CROPS = "all";

export interface YieldCropMeta {
  id: number;
  name: string;
  color: string;
}

export type YieldCalendarCrop = YieldCalendarWeek["crops"][number];

const SMALLEST_DISPLAYED_YIELD = 0.001;

function formatBelowGramYield(locale: string): string {
  return `< ${formatLocalizedNumber(SMALLEST_DISPLAYED_YIELD, locale, { maximumFractionDigits: 3 })}`;
}

export function formatCompactYield(value: number, locale: string): string {
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  if (value > 0 && value < 0.1) {
    return formatLocalizedNumber(value, locale, {
      minimumFractionDigits: 0,
      maximumFractionDigits: 3,
    });
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: value < 10 ? 1 : 0,
  });
}

/** Yield-axis tick label: one fraction digit, or up to three for very small positive scales. */
export function formatYieldAxisTick(value: number, locale: string): string {
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  if (value > 0 && value < 0.1) {
    return formatLocalizedNumber(value, locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 3,
    });
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

/** Exact segment yield (tooltip, accessible name, copied summary): two to three fraction digits. */
export function formatSegmentYield(value: number, locale: string): string {
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  });
}

/** Accessible breakdown table yield: up to three decimals, never showing a positive forecast as 0. */
export function formatForecastTableYield(value: number, locale: string): string {
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

/** Formats a Date as YYYY-MM-DD using the local calendar date. */
/** Returns the ISO-8601 week identifier (e.g. "2024-W05") for the given date. */
export function formatIsoWeek(date: Date): string {
  const utcDate = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
  );
  const day = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
  const weekNumber = Math.ceil(
    ((utcDate.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${utcDate.getUTCFullYear()}-W${String(weekNumber).padStart(2, "0")}`;
}

/** Sums the yields of crop entries sharing the same crop id. */
export function mergeCropYields(
  crops: YieldCalendarCrop[],
): YieldCalendarCrop[] {
  const totals = new Map<number, YieldCalendarCrop>();

  crops.forEach((crop) => {
    const existing = totals.get(crop.crop_id);
    totals.set(crop.crop_id, {
      ...crop,
      yield: (existing?.yield ?? 0) + crop.yield,
    });
  });

  return [...totals.values()];
}

const WEEK_LABEL_MIN_WIDTH = 36;
const MONTH_LABEL_MIN_WIDTH = 56;

export function getYieldAxisLabelStep(
  availableWidth: number,
  columnCount: number,
  period: ChartPeriod,
): number {
  if (availableWidth <= 0 || columnCount <= 1) {
    return 1;
  }

  const minimumLabelWidth =
    period === "week" ? WEEK_LABEL_MIN_WIDTH : MONTH_LABEL_MIN_WIDTH;
  const columnWidth = availableWidth / columnCount;
  return Math.max(1, Math.ceil(minimumLabelWidth / columnWidth));
}
