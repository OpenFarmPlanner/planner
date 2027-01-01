import { beforeAll, describe, expect, it } from 'vitest';

import type { BedSuggestion, RotationFinding } from '../api/types';
import {
  getBedCapacityText,
  getOkText,
  getRotationTitle,
  getSuggestionReason,
} from '../components/planting-plans/rotation/rotationCopy';
import i18n, { loadLanguages } from '../i18n/config';
import { createMeasurements } from '../utils/measurements';

const suggestion = (values: Partial<BedSuggestion>): BedSuggestion => ({
  bed_area_sqm: 23.22576, free_area_sqm: 4.645152, has_enough_area: true, is_partially_occupied: true,
  has_unmeasured_placement: false, blocking_plan: null, ...values,
} as BedSuggestion);

describe('getBedCapacityText', () => {
  beforeAll(async () => { await loadLanguages(['de']); });

  it.each([
    ['metric', '4,65 von 23,23 m² frei im Zeitraum', 'Nur 4,65 m² frei im Zeitraum, benötigt 9,29 m²'],
    ['us_customary', '50 von 250 ft² frei im Zeitraum', 'Nur 50 ft² frei im Zeitraum, benötigt 100 ft²'],
  ] as const)('names free and needed areas in a %s project (#3231)', (system, partial, insufficient) => {
    const t = i18n.getFixedT('de', ['plantingPlans', 'common']);
    const measurements = createMeasurements(system, 'de-DE', t);
    expect(getBedCapacityText(suggestion({}), 4, t, measurements)).toBe(partial);
    expect(getBedCapacityText(suggestion({ has_enough_area: false }), 9.290304, t, measurements)).toBe(insufficient);
  });
});

describe('fitting bed without an earlier plan (#3469)', () => {
  beforeAll(async () => { await loadLanguages(['de']); });

  const finding = (hasConcurrentPlans: boolean): RotationFinding => ({
    kind: 'no_history', has_concurrent_plans: hasConcurrentPlans, year: null,
    family_key: null, family_name: null,
  } as RotationFinding);
  const familyName = (): string => '';

  it.each([
    [false, 'Fruchtfolge passt: auf diesem Beet sind keine früheren Anbaupläne erfasst.',
      'Keine früheren Anbaupläne erfasst'],
    [true, 'Fruchtfolge passt.', ''],
  ])('with concurrent plans: %s', (hasConcurrentPlans, ok, reason) => {
    const t = i18n.getFixedT('de', ['plantingPlans', 'common']);
    const current = finding(hasConcurrentPlans);
    expect(getOkText(current, t, familyName)).toBe(ok);
    expect(getRotationTitle('ok', current, t, familyName)).toBe(ok);
    expect(getSuggestionReason(suggestion({ findings: [current] }), t, familyName, 'Salat')).toBe(reason);
  });
});
