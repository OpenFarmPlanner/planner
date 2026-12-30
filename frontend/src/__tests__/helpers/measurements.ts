import type { TFunction } from 'i18next';

import enCommon from '../../i18n/locales/en/common.json';
import type { UnitSystem } from '../../utils/measurementConversion';
import { createMeasurements, type Measurements } from '../../utils/measurements';

const unitText = ((key: string) => (
  (enCommon.units as Record<string, string>)[key.replace('common:units.', '')] ?? key
)) as unknown as TFunction;

/** Measurements with English symbols, for helpers that take them as an argument. */
export const testMeasurements = (system: UnitSystem = 'metric', locale = 'de-DE'): Measurements => (
  createMeasurements(system, locale, unitText)
);
