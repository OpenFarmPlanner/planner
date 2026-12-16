import { describe, expect, it } from 'vitest';
import type { PlantingPlan } from '../api/types';
import { MAX_LAYOUT_PARTS } from '../planting-plans/plantLayouts';
import { drawMoreFor } from './cropLayoutDrawMore';

const part = (extra: Record<string, unknown> = {}) => ({ x_m: 0, y_m: 0, width_m: 1, length_m: 5, ...extra });

function plan(overrides: Record<string, unknown> = {}, parts = 1, angle = true): PlantingPlan {
  const drawn = Array.from({ length: parts }, () => part(angle ? { angle_deg: 0 } : {}));
  return {
    id: 7, season: 3, updated_at: '2026-05-01T00:00:00Z', layout_location_id: 1,
    layout: { procedural: true, ...drawn[0], ...(parts > 1 ? { parts: drawn } : {}) },
    ...overrides,
  } as unknown as PlantingPlan;
}

const open = { canEdit: true, seasonId: 3 };

describe('drawMoreFor', () => {
  it('offers more rows for a drawn row plan and more areas for a drawn area plan', () => {
    expect(drawMoreFor(plan(), open)).toEqual({ tool: 'row', reason: undefined });
    expect(drawMoreFor(plan({}, 1, false), open)).toEqual({ tool: 'area', reason: undefined });
  });

  it('offers nothing for plans that were not drawn with these tools', () => {
    expect(drawMoreFor(plan({ layout: null }), open)).toBeNull();
    expect(drawMoreFor(plan({ updated_at: undefined }), open)).toBeNull();
  });

  it('names why the plan may not be changed', () => {
    expect(drawMoreFor(plan(), { canEdit: false, seasonId: 3 })?.reason).toBe('readOnly');
    expect(drawMoreFor(plan(), { canEdit: true, seasonId: 4 })?.reason).toBe('protected');
    expect(drawMoreFor(plan({ carried_over: true }), open)?.reason).toBe('protected');
    expect(drawMoreFor(plan({ actual_sowing_date: '2026-05-10' }), open)?.reason).toBe('recordedWork');
    expect(drawMoreFor(plan({ crop_loss_count: 1 }), open)?.reason).toBe('recordedWork');
    expect(drawMoreFor(plan({}, MAX_LAYOUT_PARTS), open)?.reason).toBe('partLimit');
  });

  it('keeps drawing available one part below the limit', () => {
    expect(drawMoreFor(plan({}, MAX_LAYOUT_PARTS - 1), open)?.reason).toBeUndefined();
  });
});
