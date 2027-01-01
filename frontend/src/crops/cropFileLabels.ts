import { metricUnit } from '../utils/measurements';
import type { MeasurementKind } from '../utils/measurementConversion';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The measurement a column heading names in its `{{unit}}` placeholder. */
const HEADING_KINDS: Readonly<Record<string, MeasurementKind>> = {
  'form.distanceWithinRowCm': 'smallLength',
  'form.rowSpacingCm': 'smallLength',
  'form.sowingDepthCm': 'smallLength',
  'form.averageHarvestPieceWeight': 'smallWeight',
  'form.averageHarvestBunchWeight': 'smallWeight',
  'form.harvestUnits.kg': 'weight',
  'form.harvestUnits.g': 'smallWeight',
  'germination.optimalTemperature': 'temperature',
  'germination.fields.germination_temperature_optimal_min_c': 'temperature',
  'germination.fields.germination_temperature_optimal_max_c': 'temperature',
  'germination.fields.germination_temperature_min_c': 'temperature',
  'germination.fields.stratification_temperature_min_c': 'temperature',
  'germination.fields.stratification_temperature_max_c': 'temperature',
};

/** Values of enum columns that name an area and, for some, a weight. */
const RATE_LABELS: ReadonlySet<string> = new Set([
  'form.yieldUnitPerSqm',
  'detail.seedUnits.gPerSqm',
  'detail.seedUnits.gPerRunningMeter',
  'detail.seedUnits.seedsPerSqm',
]);

/**
 * Headings that earlier exports wrote and a later release renamed (#3363). The
 * importers keep reading them, as files on users' disks are never rewritten.
 */
export const FORMER_CROP_FILE_HEADINGS: Readonly<Record<string, readonly string[]>> = {
  'form.distanceWithinRowCm': [
    'Abstand in der Reihe (cm)', 'Distance within row (cm)', 'Plantafstand in de rij (cm)',
  ],
};

/** A heading or value label of a crop file. Files hold metric values in every project. */
export function cropFileLabel(t: Translate, key: string): string {
  const kind = HEADING_KINDS[key];
  if (kind) return t(key, { unit: metricUnit(kind, t) });
  return RATE_LABELS.has(key)
    ? t(key, { area: metricUnit('area', t), weight: metricUnit('smallWeight', t) })
    : t(key);
}
