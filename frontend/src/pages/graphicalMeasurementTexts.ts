import type { TFunction } from 'i18next';
import type { PlantingClearance } from '../planting-plans/plantLayouts';
import type { UnitSystem } from '../utils/measurementConversion';
import { metreDisplay } from '../utils/metreDisplay';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';

export const MIN_CANOPY_M = 0.01;

/** Why no plant fits between the edge margins. */
export function plantClearanceMessage(t: TFunction, clearance: PlantingClearance, measurements: Measurements): string {
  const extents = metreDisplay(measurements, 'extent');
  const number = (metres: number) => extents.number(metres, { maximumFractionDigits: 3 });
  return t(`fields:individualPlants.diagnostics.noFit.${clearance.axis}`, {
    extent: number(clearance.extent), required: number(clearance.required), unit: extents.unit,
  });
}

/** The smallest spacing and margin named by the messages of plant generation. */
export function generationLimits(measurements: Measurements) {
  const spacings = metreDisplay(measurements, 'spacing');
  const text = (value: number) => `${formatLocalizedNumber(value, measurements.locale)} ${spacings.unit}`;
  return { minSpacing: text(0.01), minMargin: text(0) };
}

/** The smallest plant diameter that is saved. */
export function smallestCanopyText(measurements: Measurements): string {
  const extents = metreDisplay(measurements, 'extent');
  return `${formatLocalizedNumber(extents.limit(MIN_CANOPY_M, 'min'), measurements.locale)} ${extents.unit}`;
}

/** The recorded area of a bed on the canvas; only an area measured in feet has more than two metric decimals. */
export function bedAreaText(areaSqm: number, measurements: Measurements): string {
  return measurements.system === 'metric' || !areaSqm
    ? `${Math.round(areaSqm * 100) / 100 || '-'} ${measurements.unit('area')}` : measurements.text(areaSqm, 'area');
}

export const positiveSpacingKey = (system: UnitSystem) => (system === 'metric'
  ? 'fields:individualPlants.tools.positiveSpacing' : 'fields:individualPlants.tools.positiveSpacingInches');
