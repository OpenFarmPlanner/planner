import { describe, expect, it } from 'vitest';
import type { SeedDemand } from '../api/types';
import {
  formatPackageSelection,
  formatRequiredSeedAmount,
} from '../pages/seedDemandFormat';
import { testMeasurements } from './helpers/measurements';

const t = (key: string): string => {
  const labels: Record<string, string> = {
    'seedDemand.unitSeeds': 'Korn',
  };
  return labels[key] ?? key;
};

const metric = testMeasurements();
const us = testMeasurements('us_customary', 'en-US');

describe('formatRequiredSeedAmount', () => {
  it('always renders two fraction digits in a metric project', () => {
    expect(formatRequiredSeedAmount(1234.5, 'g', t, metric)).toBe('1.234,50 g');
    expect(formatRequiredSeedAmount(12, 'seeds', t, metric)).toBe('12,00 Korn');
  });

  it('shows ounces, and pounds from one pound on, in a project with US customary units', () => {
    expect(formatRequiredSeedAmount(35.437, 'g', t, us)).toBe('1.25 oz');
    expect(formatRequiredSeedAmount(1.5, 'g', t, us)).toBe('0.053 oz');
    expect(formatRequiredSeedAmount(453.59237, 'g', t, us)).toBe('1 lb');
    expect(formatRequiredSeedAmount(1133.98, 'g', t, us)).toBe('2.5 lb');
    expect(formatRequiredSeedAmount(12, 'seeds', t, us)).toBe('12.00 Korn');
  });
});

describe('formatPackageSelection', () => {
  it('joins the selected packages and appends counts above one', () => {
    const row = {
      package_suggestion: {
        selection: [
          { size_value: 50, size_unit: 'g', count: 1 },
          { size_value: 1000, size_unit: 'seeds', count: 3 },
        ],
      },
    } as unknown as SeedDemand;

    expect(formatPackageSelection(row, t, metric)).toBe('50 g + 1.000 Korn × 3');
  });

  it('returns an empty string when there is no selection', () => {
    expect(formatPackageSelection({} as SeedDemand, t, metric)).toBe('');
  });
});
