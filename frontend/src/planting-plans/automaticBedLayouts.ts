import type { Bed, PlantingPlan, PlantLayout } from '../api/types';
import { layoutRect, plantLayoutPieces, rowFootprint } from './plantLayouts';

export type Arrangement = { layout: PlantLayout } | { reason: 'capacity' | 'unresolved' };
type Plan = PlantingPlan & { id: number };
type Period = NonNullable<Plan['bed_layout_period']>;
type Block = { start: number; end: number; period?: Period | null };

export function isBedAreaPlan(plan: PlantingPlan): boolean {
  return plan.bed != null && plan.crop != null && !plan.row_count && !plan.layout
    && (!plan.placement_mode || plan.placement_mode === 'area') && Number(plan.area_usage_sqm) > 0;
}

function fixedBlocks(plan: Plan): Block[] {
  const period = plan.bed_layout_period;
  if (plan.layout) {
    return plantLayoutPieces(plan.layout).map(piece => {
      const rect = rowFootprint(layoutRect(piece), Number(piece.angle_deg ?? 0)).bounds;
      return { start: rect.y, end: rect.y + rect.height, period };
    });
  }
  // Stems occupy points. Their canopy and recommended spacing are not exclusive ground.
  return (plan.individual_positions ?? []).map(stem => ({
    start: Number(stem.y_m), end: Number(stem.y_m) + 0.01, period,
  }));
}

/** Peak allocated area during this plan's inclusive period, including numeric allocations. */
function exceedsCapacity(plans: Plan[], period: Period, capacity: number): boolean {
  const changes = new Map<string, number>();
  for (const plan of plans) {
    const other = plan.bed_layout_period;
    const area = Number(plan.area_usage_sqm);
    if (!other || !(area > 0) || other.start > period.end || other.end < period.start) continue;
    const start = (other.start < period.start ? period.start : other.start) + '0';
    const end = (other.end > period.end ? period.end : other.end) + '1';
    changes.set(start, (changes.get(start) ?? 0) + area);
    changes.set(end, (changes.get(end) ?? 0) - area);
  }
  let used = 0;
  return [...changes.keys()].sort().some(date => {
    used += changes.get(date)!;
    return used > capacity + 1e-8;
  });
}

/** Allocate before filtering the Graphic by date or layer. Never modify the source plans. */
export function automaticBedLayouts(plans: readonly PlantingPlan[], beds: readonly Bed[]): Map<number, Arrangement> {
  const result = new Map<number, Arrangement>();
  const byBed = new Map<number, Plan[]>();
  const dimensions = new Map(beds.map(bed => [bed.id, bed]));
  for (const plan of plans) {
    if (plan.bed == null || plan.id == null) continue;
    const group = byBed.get(plan.bed) ?? [];
    group.push({ ...plan, id: plan.id });
    byBed.set(plan.bed, group);
  }
  for (const [id, group] of byBed) {
    const bed = dimensions.get(id);
    const width = Number(bed?.width_m);
    const length = Number(bed?.length_m);
    const blocks = group.flatMap(fixedBlocks);
    const candidates = group.filter(isBedAreaPlan).sort((a, b) =>
      (a.bed_layout_period?.start ?? '').localeCompare(b.bed_layout_period?.start ?? '') || a.id - b.id);
    for (const plan of candidates) {
      const area = Number(plan.area_usage_sqm);
      const period = plan.bed_layout_period;
      if (!period || !(width > 0 && length > 0) || bed?.geometry?.reference
        || (bed?.geometry && bed.geometry.status !== 'active')) {
        result.set(plan.id, { reason: 'unresolved' });
        continue;
      }
      if (exceedsCapacity(group, period, width * length)) {
        result.set(plan.id, { reason: 'capacity' });
        continue;
      }
      const depth = Number((area / width).toFixed(9));
      const occupied = blocks.filter(b => !b.period || (b.period.start <= period.end && b.period.end >= period.start))
        .sort((a, b) => a.start - b.start);
      let y = 0;
      for (const block of occupied) {
        if (y + depth <= block.start + 1e-9) break;
        y = Math.max(y, Number(block.end.toFixed(9)));
      }
      if (y + depth > length + 1e-9) {
        result.set(plan.id, { reason: 'unresolved' });
        continue;
      }
      const layout: PlantLayout = { kind: 'area', x_m: 0, y_m: y, width_m: width, length_m: depth };
      result.set(plan.id, { layout });
      blocks.push({ start: y, end: y + depth, period });
    }
  }
  return result;
}
