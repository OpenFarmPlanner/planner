import { forwardRef, useState } from 'react';

import { useMeasurements } from '../../hooks/useMeasurements';
import type { MeasurementKind } from '../../utils/measurementConversion';
import { LocalizedDecimalField, type LocalizedDecimalFieldProps } from './LocalizedDecimalField';

export type MeasurementFieldProps = Omit<LocalizedDecimalFieldProps, 'value' | 'formatOptions'> & {
  kind: MeasurementKind;
  /** The metric value; it is shown and entered in the units of the project. */
  value: number | null | undefined;
  /** Number options for a metric project; US customary values have their own. */
  metricOptions?: Intl.NumberFormatOptions;
};

/** `LocalizedDecimalField` for a measurement: metric values in and out, project units on screen. */
export const MeasurementField = forwardRef<HTMLDivElement, MeasurementFieldProps>(
  function MeasurementField({ kind, value, onValueChange, metricOptions, ...fieldProps }, ref) {
    const measurements = useMeasurements();
    // Typing the shown number again restores the value the field opened with,
    // which may be finer than its text.
    const [initialValue] = useState(value);
    return (
      <LocalizedDecimalField
        ref={ref}
        {...fieldProps}
        value={typeof value === 'number' ? measurements.toDisplay(value, kind) : value}
        formatOptions={measurements.system === 'metric' ? metricOptions : undefined}
        onValueChange={(entered) => onValueChange(
          entered === null ? null : measurements.toMetric(entered, kind, initialValue),
        )}
      />
    );
  },
);
