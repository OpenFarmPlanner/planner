import { useState } from 'react';

import { useMeasurements } from '../../hooks/useMeasurements';
import type { MeasurementKind } from '../../utils/measurementConversion';
import { RangeField, type RangeFieldBound, type RangeFieldProps } from './RangeField';

type MeasurementBound = Omit<RangeFieldBound, 'value'> & { value: number | null | undefined };

export type MeasurementRangeFieldProps = Omit<RangeFieldProps, 'from' | 'to' | 'numberKind'> & {
  kind: MeasurementKind;
  /** Bounds in metric values; they are shown and entered in the units of the project. */
  from: MeasurementBound;
  to: MeasurementBound;
};

/** `RangeField` for a measurement: metric values in and out, project units on screen. */
export function MeasurementRangeField({ kind, from, to, ...fieldProps }: MeasurementRangeFieldProps) {
  const measurements = useMeasurements();
  // Typing a shown number again restores the value the field opened with.
  const [initial] = useState({ from: from.value, to: to.value });
  const shown = (bound: MeasurementBound, initialValue: MeasurementBound['value'], other: MeasurementBound) => ({
    ...bound,
    value: typeof bound.value === 'number' ? measurements.toDisplay(bound.value, kind) : bound.value,
    onValueChange: (entered: number | null) => {
      if (entered === null) {
        bound.onValueChange(null);
        return;
      }
      // Two bounds that read the same are one value, never a reversed range.
      const value = measurements.toMetric(entered, kind, other.value);
      bound.onValueChange(value === other.value ? value : measurements.toMetric(entered, kind, initialValue));
    },
  });
  return (
    <RangeField
      {...fieldProps}
      from={shown(from, initial.from, to)}
      to={shown(to, initial.to, from)}
    />
  );
}
