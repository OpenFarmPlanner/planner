import { useState } from 'react';

import { useMetreDisplay } from '../../hooks/useMetreDisplay';
import { useUnitSystem } from '../../hooks/useUnitSystem';
import { LocalizedDecimalField, type LocalizedDecimalFieldProps } from './LocalizedDecimalField';

export type SpacingFieldProps = Omit<LocalizedDecimalFieldProps, 'value' | 'formatOptions'> & {
  /** Metres; shown in metres, or in inches in a US project. */
  value: number | null | undefined;
  /** Number options for a metric project. */
  metricOptions?: Intl.NumberFormatOptions;
  /** Entries with more decimals are invalid in a metric project; unlimited without it. */
  metricDecimals?: number;
};

/** `LocalizedDecimalField` for a plant or row distance or an edge margin of a planting layout. */
export function SpacingField({ value, onValueChange, metricOptions, metricDecimals = 20, ...fieldProps }: SpacingFieldProps) {
  const metres = useMetreDisplay('spacing');
  const system = useUnitSystem();
  // Typing the shown number again restores the value the field opened with.
  const [opened] = useState(value);
  return <LocalizedDecimalField {...fieldProps}
    value={typeof value === 'number' ? metres.toDisplay(value) : value}
    formatOptions={system === 'metric' ? metricOptions : undefined}
    onValueChange={entered => {
      const metric = entered === null ? null : metres.fromDisplay(entered, metricDecimals, [opened]);
      if (metric === null && entered !== null) fieldProps.onInvalidValue?.();
      else onValueChange(metric);
    }} />;
}
