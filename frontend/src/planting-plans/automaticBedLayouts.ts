import type { Bed, PlantingPlan, PlantLayout } from '../api/types';
import { bedCapacityArea, firmAreaExceeded } from './bedCapacityStatus';
import { layoutRect, plantLayoutPieces, rowFootprint } from './plantLayouts';

/**
 * Why an area plan got no automatic strip (#2313): the firm stages exceed the bed (`capacity`),
 * enough area is left but no continuous strip (`fragmented`), or area, dates or dimensions are
 * unknown (`missing`).
 */
export type ArrangementReason = 'capacity' | 'fragmented' | 'missing';
export type Arrangement = { layout: PlantLayout } | { reason: ArrangementReason };
type Plan = PlantingPlan & { id: number };
type Period = NonNullable<Plan['bed_layout_period']>;
type Block = { start: number; end: number; period?: Period | null };

/** A bed plan whose area could become an automatic strip: no footprint, rows or stems of its own. */
function isBedAreaAllocation(plan: PlantingPlan): boolean {
  return plan.bed != null && plan.crop != null && !plan.row_count && !plan.layout
    && (!plan.placement_mode || plan.placement_mode === 'area');
}

export function isBedAreaPlan(plan: PlantingPlan): boolean {
  return isBedAreaAllocation(plan) && Number(plan.area_usage_sqm) > 0;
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
    const capacity = bedCapacityArea(bed);
    const blocks = group.flatMap(fixedBlocks);
    const candidates = group.filter(isBedAreaAllocation).sort((a, b) =>
      (a.bed_layout_period?.start ?? '').localeCompare(b.bed_layout_period?.start ?? '') || a.id - b.id);
    for (const plan of candidates) {
      const area = Number(plan.area_usage_sqm);
      const period = plan.bed_layout_period;
      if (!period || !(area > 0) || !(width > 0 && length > 0) || capacity === null) {
        result.set(plan.id, { reason: 'missing' });
        continue;
      }
      if (firmAreaExceeded(group, capacity, period)) {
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
      const remaining = Number((length - y).toFixed(9));
      const roundingSlack = Math.max(0, capacity - width * length);
      let placedDepth = depth;
      if (y + placedDepth > length + 1e-9) {
        if (remaining > 1e-9 && area - width * remaining <= roundingSlack + 1e-9) {
          placedDepth = remaining;
        } else {
          result.set(plan.id, { reason: 'fragmented' });
          continue;
        }
      }
      const layout: PlantLayout = { kind: 'area', x_m: 0, y_m: y, width_m: width, length_m: placedDepth };
      result.set(plan.id, { layout });
      blocks.push({ start: y, end: y + placedDepth, period });
    }
  }
  return result;
}
