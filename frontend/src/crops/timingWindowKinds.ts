import type { Crop, EffectiveCropTimingWindow, TimingWindowKind } from '../api/types';
import { TIMING_WINDOW_KINDS, windowsOfKind } from './timingWindows';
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
  const isPerennial = getEffectiveCropValue(crop, 'life_cycle') === 'perennial';
  return TIMING_WINDOW_KINDS
    .filter(kind => kind !== 'harvest' || !isPerennial)
    .map((kind) => {
      const windows = windowsOfKind(effective, kind);
      return { kind, windows, inherited: windows.length > 0 && windows.every((window) => window.inherited) };
    })
    .filter((entry) => entry.windows.length > 0);
}
