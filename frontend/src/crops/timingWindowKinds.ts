import type { Crop, EffectiveCropTimingWindow, TimingWindowKind } from '../api/types';
import {
  TIMING_WINDOW_KINDS,
  annualHarvestYearSegments,
  windowsOfKind,
  type YearSegment,
} from './timingWindows';
import { effectiveCropPlanningType } from './planningType';
import { getEffectiveCropValue } from './varietyValueSource';

export interface KindWindows {
  kind: TimingWindowKind;
  windows: EffectiveCropTimingWindow[];
  inherited: boolean;
}

/** The crop's effective timing windows, grouped per kind that has any. */
export function collectKinds(crop: Crop): KindWindows[] {
  const effective: EffectiveCropTimingWindow[] = crop.effective_timing_windows
    ?? (crop.timing_windows ?? []).map((window) => ({ ...window, inherited: false }));
  const isPerennial = effectiveCropPlanningType(crop) === 'perennial';
  return TIMING_WINDOW_KINDS
    .filter(kind => kind !== 'harvest' || !isPerennial)
    .map((kind) => {
      const windows = windowsOfKind(effective, kind);
      return { kind, windows, inherited: windows.length > 0 && windows.every((window) => window.inherited) };
    })
    .filter((entry) => entry.windows.length > 0);
}

/** The year-bar segments of a perennial crop's effective annual harvest window, or empty otherwise. */
export function perennialAnnualHarvestYearSegments(crop: Crop, year: number): YearSegment[] {
  if (effectiveCropPlanningType(crop) !== 'perennial') {
    return [];
  }
  return annualHarvestYearSegments(getEffectiveCropValue(crop, 'annual_harvest_window'), year);
}
