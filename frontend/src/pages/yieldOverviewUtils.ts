import { type YieldCalendarWeek } from "../api/api";
import { formatUsNumber } from "../harvests/harvestDisplay";
import type { Measurements } from "../utils/measurements";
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

const isUs = (measurements: Measurements | undefined): measurements is Measurements => (
  measurements !== undefined && measurements.system !== "metric"
);

/** Compact yield of a legend. Yields are in kg; `measurements` shows them in the units of the project. */
export function formatCompactYield(value: number, locale: string, measurements?: Measurements): string {
  if (isUs(measurements)) {
    const pounds = measurements.toDisplay(value, "weight");
    return pounds < 0.1
      ? formatUsNumber(value, "weight", measurements)
      : formatLocalizedNumber(pounds, locale, { maximumFractionDigits: pounds < 10 ? 1 : 0 });
  }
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
export function formatSegmentYield(value: number, locale: string, measurements?: Measurements): string {
  if (isUs(measurements)) return formatUsNumber(value, "weight", measurements);
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  });
}

/** Accessible breakdown table yield: up to three decimals, never showing a positive forecast as 0. */
export function formatForecastTableYield(value: number, locale: string, measurements?: Measurements): string {
  if (isUs(measurements)) return formatUsNumber(value, "weight", measurements);
  if (value > 0 && value < SMALLEST_DISPLAYED_YIELD / 2) {
    return formatBelowGramYield(locale);
  }
  return formatLocalizedNumber(value, locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  });
}

/** A yield in kg as an unrounded number of the shown unit, for scales. */
export function shownYield(value: number, measurements: Measurements): number {
  // The conversion of a rounded kg value must not push 10 lb just above 10.
  return isUs(measurements)
    ? Number((value / measurements.toMetric(1, "weight")).toPrecision(6)) : value;
}

export interface YieldAxis {
  /** The top of the axis in kg. */
  top: number;
  /** Labels without their unit, from zero up. */
  ticks: string[];
}

const AXIS_INTERVALS = 4;
const ROUND_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/**
 * The axis of the forecast chart. A metric axis ends at the tallest column; one in
 * pounds has round steps, because it has no metric habit to keep.
 */
export function yieldAxis(maxTotalYield: number, measurements: Measurements): YieldAxis {
  const { locale } = measurements;
  if (maxTotalYield <= 0) {
    return { top: maxTotalYield, ticks: [isUs(measurements) ? "0" : formatYieldAxisTick(0, locale)] };
  }
  const indexes = Array.from({ length: AXIS_INTERVALS + 1 }, (_, index) => index);
  if (isUs(measurements)) {
    const smallestStep = shownYield(maxTotalYield, measurements) / AXIS_INTERVALS;
    const magnitude = 10 ** Math.floor(Math.log10(smallestStep));
    const step = (ROUND_STEPS.find(candidate => candidate * magnitude >= smallestStep) ?? 10) * magnitude;
    return {
      top: measurements.toMetric(step * AXIS_INTERVALS, "weight"),
      ticks: indexes.map(index => formatLocalizedNumber(step * index, locale, { maximumFractionDigits: 6 })),
    };
  }
  const tickPrecision = maxTotalYield < 0.4 ? 3 : 1;
  return {
    top: maxTotalYield,
    ticks: indexes.map(index => formatYieldAxisTick(
      Number(((maxTotalYield / AXIS_INTERVALS) * index).toFixed(tickPrecision)), locale,
    )),
  };
}

/** Returns the ISO-8601 week identifier (e.g. "2024-W05") for the given UTC date. */
export function formatIsoWeek(date: Date): string {
  const utcDate = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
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
