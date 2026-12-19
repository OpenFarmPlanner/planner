import type { PlantingPlan } from '../api/types';
import { canModifyCropLayout } from '../planting-plans/cropLayoutPlacement';
import { MAX_LAYOUT_PARTS } from '../planting-plans/plantLayouts';

/** Why a saved plan cannot be drawn into again (#2670). */
export type DrawMoreReason = 'readOnly' | 'protected' | 'recordedWork' | 'partLimit';

export interface DrawMore {
  tool: 'row' | 'area';
  /** Set when drawing into the plan is not allowed; the action then names it. */
  reason?: DrawMoreReason;
}

const ACTUAL_DATES = [
  'actual_propagation_start_date', 'actual_sowing_date', 'actual_transplanting_date', 'actual_harvest_start_date',
  'recorded_harvest_end_date',
] as const;

/** Whether the plan has recorded work: execution dates, a recorded harvest or crop losses. */
function hasRecordedWork(plan: PlantingPlan): boolean {
  return ACTUAL_DATES.some(field => Boolean(plan[field])) || Boolean(plan.actual_harvest) || (plan.crop_loss_count ?? 0) > 0;
}

/**
 * "Draw another row" or "Draw another area" for a saved plan drawn in Graphic; null for plans that were
 * not drawn with these tools. The server stays authoritative: its checks apply to every added layout.
 */
export function drawMoreFor(
  plan: PlantingPlan, { canEdit, seasonId }: { canEdit: boolean; seasonId: number | undefined },
): DrawMore | null {
  const { layout } = plan;
  if (!layout?.procedural || !plan.updated_at) return null;
  const parts = layout.parts?.length ? layout.parts : [layout];
  const tool = parts[0].angle_deg !== undefined ? 'row' : 'area';
  const reason: DrawMoreReason | undefined = !canEdit ? 'readOnly'
    : !canModifyCropLayout(plan, seasonId) ? 'protected'
      : hasRecordedWork(plan) ? 'recordedWork'
        : parts.length >= MAX_LAYOUT_PARTS ? 'partLimit' : undefined;
  return { tool, reason };
}
