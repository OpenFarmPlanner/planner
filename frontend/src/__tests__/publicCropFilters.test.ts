import {
  EMPTY_PUBLIC_CROP_FILTERS,
  countActivePublicCropFilters,
  getPublicCropFilterOptions,
  matchesPublicCropFilters,
  type PublicCropFilterState,
} from '../crop-library/publicCropFilters';
import type { PublicCrop } from '../api/types';
import { testMeasurements } from './helpers/measurements';

const crop = (overrides: Partial<PublicCrop> = {}): PublicCrop => ({
  id: 1, name: 'Tomate', ...overrides,
} as PublicCrop);

const filters = (overrides: Partial<PublicCropFilterState> = {}): PublicCropFilterState => ({
  ...EMPTY_PUBLIC_CROP_FILTERS, ...overrides,
});

describe('countActivePublicCropFilters', () => {
  it('counts nothing when nothing is set', () => {
    expect(countActivePublicCropFilters(EMPTY_PUBLIC_CROP_FILTERS)).toBe(0);
  });

  it('counts each filled field', () => {
    expect(countActivePublicCropFilters(filters({ cropFamily: 'Nachtschatten', yieldMin: '2' }))).toBe(2);
  });

  it('does not count a field the user cleared back to empty', () => {
    expect(countActivePublicCropFilters(filters({ cropFamily: '' }))).toBe(0);
  });
});

describe('getPublicCropFilterOptions', () => {
  it('offers each distinct value once, sorted', () => {
    const options = getPublicCropFilterOptions([
      crop({ crop_family: 'Nachtschatten' }),
      crop({ crop_family: 'Doldenblütler' }),
      crop({ crop_family: 'Nachtschatten' }),
    ]);

    expect(options.cropFamilyOptions).toEqual(['Doldenblütler', 'Nachtschatten']);
  });

  it('trims values, so a stray space does not create a second option', () => {
    const options = getPublicCropFilterOptions([
      crop({ crop_family: 'Nachtschatten' }),
      crop({ crop_family: '  Nachtschatten  ' }),
    ]);

    expect(options.cropFamilyOptions).toEqual(['Nachtschatten']);
  });

  it('skips crops with the field missing or blank', () => {
    const options = getPublicCropFilterOptions([
      crop({ crop_family: 'Nachtschatten' }),
      crop({ crop_family: '' }),
      crop({}),
    ]);

    expect(options.cropFamilyOptions).toEqual(['Nachtschatten']);
  });

  it('offers varieties and nutrient demands the same way', () => {
    const options = getPublicCropFilterOptions([
      crop({ variety: 'Roma', nutrient_demand: 'high' }),
      crop({ variety: 'Cherry', nutrient_demand: 'high' }),
    ]);

    expect(options.varietyOptions).toEqual(['Cherry', 'Roma']);
    expect(options.nutrientOptions).toEqual(['high']);
  });

  it('has nothing to offer for an empty library', () => {
    expect(getPublicCropFilterOptions([])).toEqual({
      cropFamilyOptions: [], varietyOptions: [], nutrientOptions: [],
      plantHealthOptions: [], plantHealthValues: new Map(), generalEntries: new Map(),
    });
  });
});

describe('matchesPublicCropFilters', () => {
  it('matches everything when no filter is set', () => {
    expect(matchesPublicCropFilters(crop(), EMPTY_PUBLIC_CROP_FILTERS, testMeasurements())).toBe(true);
  });

  describe('attribute filters', () => {
    it('matches an exact crop family', () => {
      expect(matchesPublicCropFilters(crop({ crop_family: 'Nachtschatten' }), filters({ cropFamily: 'Nachtschatten' }), testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ crop_family: 'Doldenblütler' }), filters({ cropFamily: 'Nachtschatten' }), testMeasurements())).toBe(false);
    });

    it('requires equality, so one family is not matched by a longer one', () => {
      // The options come from the data, so a shorter name can be a prefix of a longer one.
      expect(matchesPublicCropFilters(
        crop({ crop_family: 'Nachtschattengewächse' }),
        filters({ cropFamily: 'Nachtschatten' }),
        testMeasurements(),
      )).toBe(false);
      expect(matchesPublicCropFilters(crop({ variety: 'Roma VF' }), filters({ variety: 'Roma' }), testMeasurements())).toBe(false);
    });

    it('excludes a crop with the attribute missing', () => {
      expect(matchesPublicCropFilters(crop({}), filters({ cropFamily: 'Nachtschatten' }), testMeasurements())).toBe(false);
    });

    it('filters by variety and nutrient demand too', () => {
      expect(matchesPublicCropFilters(crop({ variety: 'Roma' }), filters({ variety: 'Roma' }), testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ nutrient_demand: 'high' }), filters({ nutrientDemand: 'low' }), testMeasurements())).toBe(false);
    });
  });

  describe('cultivation type', () => {
    it('matches a crop offering that type', () => {
      expect(matchesPublicCropFilters(
        crop({ cultivation_types: ['direct_sowing'] } as Partial<PublicCrop>),
        filters({ cultivationType: 'direct_sowing' }),
        testMeasurements(),
      )).toBe(true);
    });

    it('falls back to the legacy single type', () => {
      expect(matchesPublicCropFilters(
        crop({ cultivation_type: 'pre_cultivation' } as Partial<PublicCrop>),
        filters({ cultivationType: 'pre_cultivation' }),
        testMeasurements(),
      )).toBe(true);
    });

    it('prefers the list over the legacy field when both are present', () => {
      expect(matchesPublicCropFilters(
        crop({ cultivation_types: ['direct_sowing'], cultivation_type: 'pre_cultivation' } as Partial<PublicCrop>),
        filters({ cultivationType: 'pre_cultivation' }),
        testMeasurements(),
      )).toBe(false);
    });

    it('"both" requires the crop to offer both, not either', () => {
      const bothFilter = filters({ cultivationType: 'both' });

      expect(matchesPublicCropFilters(
        crop({ cultivation_types: ['direct_sowing', 'pre_cultivation'] } as Partial<PublicCrop>),
        bothFilter,
        testMeasurements(),
      )).toBe(true);
      expect(matchesPublicCropFilters(
        crop({ cultivation_types: ['direct_sowing'] } as Partial<PublicCrop>),
        bothFilter,
        testMeasurements(),
      )).toBe(false);
    });

    it('excludes a crop with no cultivation type at all', () => {
      expect(matchesPublicCropFilters(crop({}), filters({ cultivationType: 'direct_sowing' }), testMeasurements())).toBe(false);
    });
  });

  describe('numeric ranges', () => {
    it('applies a minimum, inclusively', () => {
      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 30 }), filters({ growthDaysMin: '30' }), testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 29 }), filters({ growthDaysMin: '30' }), testMeasurements())).toBe(false);
    });

    it('applies a maximum, inclusively', () => {
      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 60 }), filters({ growthDaysMax: '60' }), testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 61 }), filters({ growthDaysMax: '60' }), testMeasurements())).toBe(false);
    });

    it('applies both ends together', () => {
      const range = filters({ growthDaysMin: '30', growthDaysMax: '60' });

      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 45 }), range, testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ growth_duration_pre_cultivation_days: 90 }), range, testMeasurements())).toBe(false);
    });

    it('matches either growth duration, or that of the cultivation type chosen (#3500)', () => {
      const both = crop({
        cultivation_types: ['pre_cultivation', 'direct_sowing'],
        growth_duration_pre_cultivation_days: 52, growth_duration_direct_sowing_days: 66,
      });
      const matches = (values: Parameters<typeof filters>[0], entry = both) => (
        matchesPublicCropFilters(entry, filters(values), testMeasurements())
      );

      expect(matches({ growthDaysMin: '60' })).toBe(true);
      expect(matches({ growthDaysMax: '60' })).toBe(true);
      // No single duration lies in between.
      expect(matches({ growthDaysMin: '55', growthDaysMax: '60' })).toBe(false);
      expect(matches({ growthDaysMin: '60', cultivationType: 'pre_cultivation' })).toBe(false);
      expect(matches({ growthDaysMin: '60', cultivationType: 'direct_sowing' })).toBe(true);
      // A value of a type the entry no longer offers is not shown, so it does not match.
      expect(matches({ growthDaysMin: '60' }, { ...both, cultivation_types: ['pre_cultivation'] })).toBe(false);
    });

    it('excludes a crop with no value once a bound is set', () => {
      // An unknown duration cannot be shown to satisfy "at least 30 days".
      expect(matchesPublicCropFilters(crop({}), filters({ growthDaysMin: '30' }), testMeasurements())).toBe(false);
      expect(matchesPublicCropFilters(crop({}), filters({ growthDaysMax: '30' }), testMeasurements())).toBe(false);
    });

    it('still includes a crop with no value when no bound is set', () => {
      expect(matchesPublicCropFilters(crop({}), EMPTY_PUBLIC_CROP_FILTERS, testMeasurements())).toBe(true);
    });

    it('filters expected yield the same way', () => {
      expect(matchesPublicCropFilters(crop({ expected_yield: 5, harvest_method: 'per_sqm' }), filters({ yieldMin: '2', yieldMax: '10' }), testMeasurements())).toBe(true);
      expect(matchesPublicCropFilters(crop({ expected_yield: 1, harvest_method: 'per_sqm' }), filters({ yieldMin: '2' }), testMeasurements())).toBe(false);
      expect(matchesPublicCropFilters(crop({ expected_yield: 20, harvest_method: 'per_sqm' }), filters({ yieldMax: '10' }), testMeasurements())).toBe(false);
    });

    it('excludes a crop with no yield once a yield bound is set', () => {
      // The yield range is a second copy of the same logic, so it needs its own guard.
      expect(matchesPublicCropFilters(crop({}), filters({ yieldMin: '2' }), testMeasurements())).toBe(false);
      expect(matchesPublicCropFilters(crop({}), filters({ yieldMax: '10' }), testMeasurements())).toBe(false);
    });

    it('excludes a yield per plant or without a unit once a yield bound is set', () => {
      for (const harvest_method of ['per_plant', ''] as const) {
        const entry = crop({ expected_yield: 4, harvest_method });
        expect(matchesPublicCropFilters(entry, filters({ yieldMin: '3' }), testMeasurements())).toBe(false);
        expect(matchesPublicCropFilters(entry, filters({ yieldMax: '5' }), testMeasurements())).toBe(false);
        expect(matchesPublicCropFilters(entry, EMPTY_PUBLIC_CROP_FILTERS, testMeasurements())).toBe(true);
      }
    });

    it('judges a variety without its own harvest method by the species entry', () => {
      const entries = [
        crop({ id: 1, crop_species: 7, variety: '', harvest_method: 'per_sqm' }),
        crop({ id: 2, crop_species: 7, variety: 'Fläche', expected_yield: 4 }),
        crop({ id: 3, crop_species: 7, variety: 'Pflanze', expected_yield: 4, harvest_method: 'per_plant' }),
      ];
      const { generalEntries } = getPublicCropFilterOptions(entries);

      expect(entries.filter((entry) => matchesPublicCropFilters(
        entry, filters({ yieldMin: '3' }), testMeasurements(), undefined, generalEntries,
      )).map((entry) => entry.id)).toEqual([2]);
    });

    it('treats a zero bound as a real bound, not as "unset"', () => {
      // '0' is truthy as a string, so the filter applies.
      expect(matchesPublicCropFilters(crop({ expected_yield: -1, harvest_method: 'per_sqm' } as Partial<PublicCrop>), filters({ yieldMin: '0' }), testMeasurements())).toBe(false);
      expect(matchesPublicCropFilters(crop({ expected_yield: 0, harvest_method: 'per_sqm' }), filters({ yieldMin: '0' }), testMeasurements())).toBe(true);
    });
  });

  it('requires every active filter to match, not just one', () => {
    const both = filters({ cropFamily: 'Nachtschatten', variety: 'Roma' });

    expect(matchesPublicCropFilters(crop({ crop_family: 'Nachtschatten', variety: 'Roma' }), both, testMeasurements())).toBe(true);
    expect(matchesPublicCropFilters(crop({ crop_family: 'Nachtschatten', variety: 'Cherry' }), both, testMeasurements())).toBe(false);
  });
});

describe('seed type filter', () => {
  const sorte = (seed_type: PublicCrop['seed_type']): PublicCrop => crop({ variety: 'Sacher', seed_type });

  it('counts as an active filter', () => {
    expect(countActivePublicCropFilters(filters({ seedType: 'f1_hybrid' }))).toBe(1);
  });

  it('matches only the chosen type, so an unknown Sorte is not treated as a different one', () => {
    const f1 = filters({ seedType: 'f1_hybrid' });
    expect(matchesPublicCropFilters(sorte('f1_hybrid'), f1, testMeasurements())).toBe(true);
    expect(matchesPublicCropFilters(sorte('open_pollinated'), f1, testMeasurements())).toBe(false);
    expect(matchesPublicCropFilters(sorte(''), f1, testMeasurements())).toBe(false);
  });

  it('finds Sorten without a seed type through the unknown option', () => {
    const unknown = filters({ seedType: 'unknown' });
    expect(matchesPublicCropFilters(sorte(''), unknown, testMeasurements())).toBe(true);
    expect(matchesPublicCropFilters(sorte(undefined), unknown, testMeasurements())).toBe(true);
    expect(matchesPublicCropFilters(sorte('f1_hybrid'), unknown, testMeasurements())).toBe(false);
  });

  it('never matches a species-level row while the filter is active', () => {
    expect(matchesPublicCropFilters(crop({ variety: '', seed_type: '' }), filters({ seedType: 'unknown' }), testMeasurements())).toBe(false);
  });

  it('leaves every row in when the filter is off', () => {
    expect(matchesPublicCropFilters(crop({ variety: '' }), filters(), testMeasurements())).toBe(true);
  });
});

describe('plant-health filters', () => {
  const a = { name: 'Same label', catalogue_identity: '00000000-0000-4000-8000-000000000001' };
  const b = { name: 'Same label', catalogue_identity: '00000000-0000-4000-8000-000000000002' };
  it('requires every stable identity and preserves null inheritance versus explicit empty', () => {
    const parent = crop({ id: 10, crop_species: 7, plant_health: { entries: [a, b] } });
    const inheriting = crop({ id: 11, crop_species: 7, variety: 'Inherits', plant_health: null });
    const empty = crop({ id: 12, crop_species: 7, variety: 'Empty', plant_health: { entries: [] } });
    const own = crop({ id: 13, crop_species: 7, variety: 'Own', plant_health: { entries: [a] } });
    const crops = [parent, inheriting, empty, own];
    const options = getPublicCropFilterOptions(crops);
    const both = filters({ plantHealth: [a, { ...b, name: 'Another translation' }] });
    expect(crops.filter(row => matchesPublicCropFilters(row, both, testMeasurements(), options.plantHealthValues)).map(row => row.id)).toEqual([10, 11]);
    expect(matchesPublicCropFilters(own, filters({ plantHealth: [a] }), testMeasurements(), options.plantHealthValues)).toBe(true);
    expect(options.plantHealthOptions).toEqual([a, b]);
    expect(countActivePublicCropFilters(both)).toBe(1);
    expect(countActivePublicCropFilters(filters({ plantHealth: [] }))).toBe(0);
  });
  it('never derives official filter options from legacy prose or unresolved names', () => {
    expect(getPublicCropFilterOptions([crop({ pests_diseases: 'Repels aphids', plant_health: { entries: [{ name: 'Local only' }] } })]).plantHealthOptions).toEqual([]);
  });
  it('inherits from the first general entry just like the hierarchy when legacy duplicates remain', () => {
    const first = crop({ id: 10, crop_species: 7, plant_health: { entries: [a] } });
    const duplicate = crop({ id: 11, crop_species: 7, plant_health: { entries: [b] } });
    const variety = crop({ id: 12, crop_species: 7, variety: 'Inherits', plant_health: null });
    const options = getPublicCropFilterOptions([first, duplicate, variety]);
    expect(matchesPublicCropFilters(variety, filters({ plantHealth: [a] }), testMeasurements(), options.plantHealthValues)).toBe(true);
    expect(matchesPublicCropFilters(variety, filters({ plantHealth: [b] }), testMeasurements(), options.plantHealthValues)).toBe(false);
    const unspecified = getPublicCropFilterOptions([{ ...first, plant_health: null }, duplicate, variety]);
    expect(matchesPublicCropFilters(variety, filters({ plantHealth: [b] }), testMeasurements(), unspecified.plantHealthValues)).toBe(false);
  });
});

describe('values a variety inherits from its species entry (#3538)', () => {
  const general = crop({
    id: 20, crop_species: 8, nutrient_demand: 'high', growth_duration_pre_cultivation_days: 90,
    expected_yield: 4, harvest_method: 'per_sqm', cultivation_types: ['pre_cultivation'],
  } as Partial<PublicCrop>);
  const inheriting = crop({ id: 21, crop_species: 8, variety: 'Inherits' });
  const own = crop({
    id: 22, crop_species: 8, variety: 'Own', nutrient_demand: 'low', growth_duration_pre_cultivation_days: 40,
    expected_yield: 1, cultivation_types: ['direct_sowing'], growth_duration_direct_sowing_days: 40,
  } as Partial<PublicCrop>);
  const crops = [general, inheriting, own];
  const matching = (value: Partial<PublicCropFilterState>) => {
    const { plantHealthValues, generalEntries } = getPublicCropFilterOptions(crops);
    return crops.filter((row) => matchesPublicCropFilters(
      row, filters(value), testMeasurements(), plantHealthValues, generalEntries,
    )).map((row) => row.id);
  };

  it.each<Partial<PublicCropFilterState>>([
    { nutrientDemand: 'high' },
    { growthDaysMin: '60' },
    { yieldMin: '3' },
    { cultivationType: 'pre_cultivation' },
    { cultivationType: 'pre_cultivation', growthDaysMin: '60' },
  ])('lists the inheriting variety for %o and judges an own value by itself', (value) => {
    expect(matching(value)).toEqual([20, 21]);
  });
});
