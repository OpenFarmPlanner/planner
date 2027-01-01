import type { ReactElement } from 'react';

import { FilterNumberField } from '../components/filters/FilterNumberField';
import { filterBoundFieldSx } from '../components/filters/filterFieldStyles';
import { MeasurementField } from '../components/inputs/MeasurementField';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import type { YieldBounds } from './cropMeasurements';

interface YieldFilterFieldsProps {
  /** Bounds in kg/m², as entered; the fields show them in the units of the project. */
  bounds: YieldBounds;
  onBoundChange: (bound: keyof YieldBounds, value: string) => void;
}

/** The yield range of the crop and library filters. */
export function YieldFilterFields({ bounds, onBoundChange }: YieldFilterFieldsProps): ReactElement {
  const { t } = useTranslation('crops');
  const measurements = useMeasurements();
  return (
    <>
      {(['yieldMin', 'yieldMax'] as const).map((bound) => {
        const label = t(`filters.${bound}`, { area: measurements.unit('area') });
        return measurements.system === 'metric' ? (
          <FilterNumberField key={bound} label={label} value={bounds[bound]} inputMode="decimal"
            onValueChange={(value) => onBoundChange(bound, value)} />
        ) : (
          <MeasurementField key={bound} label={label} size="small" kind="yieldPerArea" sx={filterBoundFieldSx}
            value={bounds[bound] ? Number(bounds[bound]) : null}
            onValueChange={(value) => onBoundChange(bound, value === null ? '' : String(value))} />
        );
      })}
    </>
  );
}
