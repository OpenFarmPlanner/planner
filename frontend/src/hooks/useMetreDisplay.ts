import { useMemo } from 'react';
import { metreDisplay, type MetreDisplay, type MetreRole } from '../utils/metreDisplay';
import { useMeasurements } from './useMeasurements';

/** The metres of Graphic in the units of the active project. */
export function useMetreDisplay(role: MetreRole): MetreDisplay {
  const measurements = useMeasurements();
  return useMemo(() => metreDisplay(measurements, role), [measurements, role]);
}
