import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import i18n from '../i18n';
import { loadLanguages } from '../i18n/config';
import {
  getPinnedFieldLabels,
  hasLibraryPinFormValue,
  isLibraryFieldPinned,
  isLibraryPinGroupPinned,
  libraryPinnedFieldsForSave,
  setLibraryPinGroup,
} from '../crops/libraryFieldPin';
import type { CultivationType } from '../api/types';
import { testMeasurements } from './helpers/measurements';

describe('library field pins in the crop form', () => {
  it('pins a form control as all of its compared model fields', () => {
    const pinned = setLibraryPinGroup([], 'cultivation_types', true);

    expect(pinned).toEqual(['cultivation_type', 'cultivation_types']);
    expect(isLibraryPinGroupPinned(pinned, 'cultivation_types')).toBe(true);
    expect(setLibraryPinGroup(pinned, 'cultivation_types', false)).toEqual([]);
  });

  it('maps a centimeter form field to its SI model field', () => {
    expect(setLibraryPinGroup(['notes'], 'row_spacing_cm', true)).toEqual(['notes', 'row_spacing_m']);
  });

  it('releases the pin of a field the form left empty when saving', () => {
    expect(libraryPinnedFieldsForSave({
      library_pinned_fields: ['expected_yield', 'growth_duration_pre_cultivation_days', 'seed_rate_value'],
      growth_duration_pre_cultivation_days: 80,
      expected_yield: undefined,
    })).toEqual(['growth_duration_pre_cultivation_days', 'seed_rate_value']);
  });

  it('treats a cultivation choice as a value', () => {
    expect(hasLibraryPinFormValue({ cultivation_type: 'pre_cultivation' }, 'cultivation_types')).toBe(true);
    expect(hasLibraryPinFormValue({ notes: '' }, 'notes')).toBe(false);
  });

  it('shows a pin only for a pinned field that carries a value', () => {
    const crop = { library_pinned_fields: ['growth_duration_pre_cultivation_days', 'notes'], growth_duration_pre_cultivation_days: 35, notes: '' };

    expect(isLibraryFieldPinned(crop, 'growth_duration_pre_cultivation_days')).toBe(true);
    expect(isLibraryFieldPinned(crop, 'notes')).toBe(false);
    expect(isLibraryFieldPinned(crop, 'harvest_duration_days')).toBe(false);
    // Each growth duration has its own pin (#3500).
    expect(isLibraryFieldPinned({ ...crop, growth_duration_direct_sowing_days: 50 }, 'growth_duration_direct_sowing_days')).toBe(false);
  });

  it('names the cultivation type of a pinned growth duration only where the crop offers both (#3500)', async () => {
    await loadLanguages(['de']);
    const translate = i18n.getFixedT('de', 'crops') as TFunction;
    const labels = (types: CultivationType[]) => getPinnedFieldLabels({
      library_pinned_fields: ['growth_duration_direct_sowing_days'], cultivation_types: types,
    }, translate, testMeasurements());
    expect(labels(['direct_sowing'])).toEqual(['Wachstumsdauer (Tage)']);
    expect(labels(['pre_cultivation', 'direct_sowing'])).toEqual(['Direktsaat: Wachstumsdauer (Tage)']);
  });

  it.each([
    ['de', ['Geeignete Lichtverhältnisse', 'Wasserbedarf', 'Winterhärte']],
    ['en', ['Suitable light conditions', 'Water requirement', 'Winter hardiness']],
    ['nl', ['Geschikte lichtomstandigheden', 'Waterbehoefte', 'Winterhardheid']],
  ] as const)('formats pinned site-requirement fields as localized names in %s', async (language, expected) => {
    await loadLanguages([language]);
    const translate = i18n.getFixedT(language, 'crops') as TFunction;

    expect(getPinnedFieldLabels({
      library_pinned_fields: ['light_requirement', 'water_requirement', 'winter_hardiness'],
    }, translate, testMeasurements())).toEqual(expected);
  });

  it('uses the form units for pinned spacing and physical fields in metric and US customary projects (#3345)', async () => {
    await loadLanguages(['de', 'en']);
    const de = i18n.getFixedT('de', 'crops') as TFunction;
    const en = i18n.getFixedT('en', 'crops') as TFunction;
    const crop = {
      library_pinned_fields: [
        'distance_within_row_m',
        'row_spacing_m',
        'sowing_depth_m',
        'germination_temperature_min_c',
        'average_harvest_piece_weight_g',
      ],
    };

    expect(getPinnedFieldLabels(crop, de, testMeasurements('metric', 'de-DE'))).toEqual([
      'Pflanzabstand (cm)',
      'Reihenabstand (cm)',
      'Saattiefe (cm)',
      'Mindestkeimtemperatur (°C)',
      'Durchschnittsgewicht (g je Stück)',
    ]);
    expect(getPinnedFieldLabels(crop, en, testMeasurements('us_customary', 'en-US'))).toEqual([
      'In-row spacing (in)',
      'Row spacing (in)',
      'Sowing depth (in)',
      'Minimum germination temperature (°F)',
      'Average weight (oz per piece)',
    ]);
  });
});


it('pins only the official plant-health segment and releases a private-only pin', () => {
  const value = { plant_health: { entries: [{ name: 'Private' }] }, library_pinned_fields: ['plant_health'] };
  expect(hasLibraryPinFormValue(value, 'plant_health')).toBe(false);
  expect(libraryPinnedFieldsForSave(value)).toEqual([]);
  expect(hasLibraryPinFormValue({ plant_health: { entries: [{ name: 'Same label', catalogue_identity: '00000000-0000-4000-8000-000000000001' }] } }, 'plant_health')).toBe(true);
});
