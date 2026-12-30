import { describe, expect, it } from 'vitest';
import type { PlantingPlan } from '../api/types';
import { proposeCropLayout } from '../planting-plans/cropLayoutPlacement';

describe('proposeCropLayout', () => {
  it('prefers the full bed width when both proposals miss the area by half a hundredth', () => {
    // 1.3 x 0.35 m is 0.455 m², which must round up as it always did in a metric project.
    expect(proposeCropLayout({ area_usage_sqm: 0.45 } as PlantingPlan, { widthM: 1.3, lengthM: 5 }))
      .toMatchObject({ width_m: 1.3, length_m: 0.35 });
  });
});
