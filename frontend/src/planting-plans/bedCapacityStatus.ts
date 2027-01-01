import type { Bed, PlantingPlan } from '../api/types';
import { formatIsoDate, parseIsoDate } from '../utils/isoDate';
import { capacityArea, footGridArea } from '../utils/measurementConversion';
import { AREA_UNIT_NOISE, AREA_UNITS_PER_SQM, toAreaUnits, toCapacityUnits } from './areaUnits';

const DAY_MS = 86_400_000;

/** Inclusive ISO calendar dates. */
export interface DateWindow {
  start: string;
  end: string;
}

export interface BedCapacityExcess {
  start: string;
  end: string;
  requiredSqm: number;
  availableSqm: number;
  excessSqm: number;
}

/**
 * `overAllocated`: the firm stages of the bed's plans need more than its area (#2313).
 * `succession`: only a permitted soft harvest stage overlaps a follow-up beyond the area.
 */
export interface BedCapacitySummary {
  kind: 'overAllocated' | 'succession';
  excess: BedCapacityExcess;
}

interface Allocation {
  start: number;
  end: number;
  units: number;
}

interface ExcessInterval {
  start: number;
  end: number;
  peak: number;
}

const toDay = (value: string | null | undefined): number | null => {
  const date = parseIsoDate(value);
  return date ? date.getTime() / DAY_MS : null;
};
const toIso = (day: number): string => formatIsoDate(new Date(day * DAY_MS));

/** The bed capacity area for the view date; null when the bed has no recorded, active size. */
export function bedCapacityArea(bed: Bed | undefined): number | null {
  if (!bed || bed.geometry?.reference || (bed.geometry && bed.geometry.status !== 'active')) return null;
  const area = Number(bed.area_sqm);
  if (area > 0) return capacityArea(bed.area_sqm, bed.length_m, bed.width_m);
  const width = Number(bed.width_m);
  const length = Number(bed.length_m);
  if (Number.isFinite(width) && Number.isFinite(length) && width > 0 && length > 0) {
    return footGridArea(length, width) ?? width * length;
  }
  return null;
}

/** A plan's exclusive bed area. Unknown areas and individual stems claim none, never a guessed one. */
export function knownBedArea(plan: PlantingPlan): number | null {
  if (plan.placement_mode === 'individual_bed') return null;
  const area = Number(plan.area_usage_sqm);
  return area > 0 ? area : null;
}

function allocations(plans: readonly PlantingPlan[], stage: 'firm' | 'occupied'): Allocation[] {
  const seen = new Set<number>();
  return plans.flatMap(plan => {
    const period = plan.bed_layout_period;
    const area = knownBedArea(plan);
    if (!period || area === null || (plan.id != null && seen.has(plan.id))) return [];
    if (plan.id != null) seen.add(plan.id);
    const start = toDay(period.start);
    const end = toDay(stage === 'firm' ? period.end : period.occupied_end ?? period.end);
    return start === null || end === null || end < start ? [] : [{ start, end, units: toAreaUnits(area) }];
  });
}

/** Inclusive day intervals in which the allocations exceed the capacity, with their peak. */
function excessIntervals(items: readonly Allocation[], capacity: number): ExcessInterval[] {
  const changes = new Map<number, number>();
  for (const { start, end, units } of items) {
    changes.set(start, (changes.get(start) ?? 0) + units);
    changes.set(end + 1, (changes.get(end + 1) ?? 0) - units);
  }
  const result: ExcessInterval[] = [];
  let used = 0;
  let open: { start: number; peak: number } | null = null;
  for (const day of [...changes.keys()].sort((a, b) => a - b)) {
    used += changes.get(day)!;
    if (used - capacity > AREA_UNIT_NOISE) {
      if (open) open.peak = Math.max(open.peak, used);
      else open = { start: day, peak: used };
    } else if (open) {
      result.push({ ...open, end: day - 1 });
      open = null;
    }
  }
  return result;
}

/** Whether firm stages exceed the area on any day of the inclusive window (automatic layouts). */
export function firmAreaExceeded(plans: readonly PlantingPlan[], capacitySqm: number, window: DateWindow): boolean {
  const start = toDay(window.start);
  const end = toDay(window.end);
  return start !== null && end !== null && excessIntervals(allocations(plans, 'firm'), toCapacityUnits(capacitySqm))
    .some(interval => interval.start <= end && interval.end >= start);
}

/** The window clipped to the dates for which the bed's recorded size applies. */
function geometryWindow(bed: Bed, window: DateWindow): [number, number] | null {
  let start = toDay(window.start);
  let end = toDay(window.end);
  if (start === null || end === null) return null;
  const from = toDay(bed.geometry?.effective_from);
  const next = toDay(bed.geometry?.next_effective_from);
  if (from !== null) start = Math.max(start, from);
  if (next !== null) end = Math.min(end, next - 1);
  return start <= end ? [start, end] : null;
}

/**
 * One bed's capacity state in the window, from the server's firm and occupied periods (#2313).
 * A firm excess is certain even with unknown areas; nothing is claimed without a recorded size.
 */
export function bedCapacitySummary(plans: readonly PlantingPlan[], bed: Bed, window: DateWindow): BedCapacitySummary | null {
  const capacity = bedCapacityArea(bed);
  const range = geometryWindow(bed, window);
  if (capacity === null || !range) return null;
  const capacityUnits = toCapacityUnits(capacity);
  const own = plans.filter(plan => plan.bed === bed.id);
  for (const stage of ['firm', 'occupied'] as const) {
    const hit = excessIntervals(allocations(own, stage), capacityUnits)
      .find(interval => interval.start <= range[1] && interval.end >= range[0]);
    if (hit) {
      return {
        kind: stage === 'firm' ? 'overAllocated' : 'succession',
        excess: {
          start: toIso(hit.start), end: toIso(hit.end),
          requiredSqm: hit.peak / AREA_UNITS_PER_SQM, availableSqm: capacityUnits / AREA_UNITS_PER_SQM,
          excessSqm: (hit.peak - capacityUnits) / AREA_UNITS_PER_SQM,
        },
      };
    }
  }
  return null;
}

/** The reference window widened by the firm periods of the plans shown for it. */
export function capacityWindow(reference: DateWindow, shown: readonly PlantingPlan[]): DateWindow {
  let { start, end } = reference;
  for (const plan of shown) {
    const period = plan.bed_layout_period;
    if (!period) continue;
    if (period.start < start) start = period.start;
    if (period.end > end) end = period.end;
  }
  return { start, end };
}

/**
 * How many m² the plan's firm stage lacks on its bed at the tightest day, with the
 * plan itself counted once and the others' firm stages as stored (#1519); null when
 * it fits or when its area, its period or the bed's size is unknown. A live estimate:
 * the server's save check decides.
 */
export function firmAreaShortage(plans: readonly PlantingPlan[], bed: Bed, planId: number): number | null {
  const capacity = bedCapacityArea(bed);
  const plan = plans.find(item => item.id === planId);
  const [own] = plan && plan.bed === bed.id ? allocations([plan], 'firm') : [];
  if (capacity === null || !own) return null;
  const others = allocations(plans.filter(item => item.bed === bed.id && item.id !== planId), 'firm');
  // Occupied area only grows on a plan's first day, so the peak is on one of these.
  const days = [own.start, ...others.map(item => item.start).filter(day => day > own.start && day <= own.end)];
  const peak = Math.max(...days.map(day => others
    .filter(item => item.start <= day && day <= item.end)
    .reduce((total, item) => total + item.units, 0)));
  const shortage = own.units + peak - toCapacityUnits(capacity);
  return shortage > AREA_UNIT_NOISE ? shortage / AREA_UNITS_PER_SQM : null;
}
