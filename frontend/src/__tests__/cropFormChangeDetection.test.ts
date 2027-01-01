import {
  hasEffectiveCropFormChanges,
  normalizeCropFormData,
} from '../crops/cropFormChangeDetection';
import type { Crop } from '../api/types';
import { testMeasurements } from './helpers/measurements';

const unchanged = (a: Partial<Crop>, b: Partial<Crop>) => hasEffectiveCropFormChanges(a, b, testMeasurements());

describe('hasEffectiveCropFormChanges', () => {
  it('reports no change for an untouched form', () => {
    const crop = { name: 'Salat', growth_duration_days: 30 } as Partial<Crop>;

    expect(unchanged(crop, { ...crop })).toBe(false);
  });

  it('reports a real edit', () => {
    expect(unchanged({ name: 'Salat' }, { name: 'Spinat' })).toBe(true);
  });

  it('detects adding, moving and clearing only the annual harvest window', () => {
    const original = { annual_harvest_window: '09-01/10-15', first_harvest_delay_years: null };
    const empty = { ...original, annual_harvest_window: '' };
    expect(hasEffectiveCropFormChanges(empty, original, testMeasurements())).toBe(true);
    expect(hasEffectiveCropFormChanges(original, { ...original, annual_harvest_window: '12-15/02-29' }, testMeasurements())).toBe(true);
    expect(hasEffectiveCropFormChanges(original, empty, testMeasurements())).toBe(true);
  });

  it('saves health-only edits and distinguishes inheritance from an empty override', () => {
    const selected = { entries: [{ name: 'Explicit local name' }] };
    expect(unchanged({}, { plant_health: selected })).toBe(true);
    expect(unchanged({ plant_health: selected }, { plant_health: null })).toBe(true);
    expect(unchanged({ plant_health: null }, { plant_health: { entries: [] } })).toBe(true);
    expect(unchanged({ plant_health: selected }, { plant_health: { entries: [{ name: ' Explicit  local name ' }] } })).toBe(false);
  });

  it('reports an edit of only the groups', () => {
    expect(unchanged({ name: 'Dill' }, { name: 'Dill', tags: ['Kräuter'] })).toBe(true);
    expect(unchanged({ tags: ['Kräuter'] }, { tags: [] })).toBe(true);
    expect(unchanged({ tags: ['Kräuter'] }, { tags: [' Kräuter '] })).toBe(false);
  });

  it('reports an edit of only the Latin name or the rotation break', () => {
    expect(unchanged({ name: 'Salat' }, { name: 'Salat', botanical_name: 'Lactuca sativa' })).toBe(true);
    expect(unchanged({ rotation_break_years: 2 }, { rotation_break_years: 3 })).toBe(true);
    expect(unchanged({ rotation_break_years: 2 }, { rotation_break_years: null } as Partial<Crop>)).toBe(true);
    expect(unchanged({ name: 'Tomate', crop_species: null }, { name: 'Tomate', crop_species: 7 })).toBe(true);
  });

  it('reports a changed library link even when no value differs', () => {
    expect(unchanged({ name: 'Rucola', source_public_crop: null }, { name: 'Rucola', source_public_crop: 50 })).toBe(true);
    expect(unchanged({ name: 'Rucola', source_public_crop: 60 }, { name: 'Rucola', source_public_crop: 50 })).toBe(true);
    expect(unchanged({ name: 'Rucola' }, { name: 'Rucola', source_public_crop: null })).toBe(false);
  });

  describe('edits that only look like edits', () => {
    it('ignores surrounding whitespace', () => {
      expect(unchanged({ name: 'Salat' }, { name: '  Salat  ' })).toBe(false);
    });

    it('treats an emptied field and an absent one as the same', () => {
      expect(unchanged({ notes: 'x' }, { notes: '' })).toBe(true);
      expect(unchanged({ notes: '' }, {})).toBe(false);
      expect(unchanged({ notes: '   ' }, { notes: null } as Partial<Crop>)).toBe(false);
    });

    it('compares numbers by value, not by how they were typed', () => {
      expect(unchanged(
        { growth_duration_days: 30 },
        { growth_duration_days: '30' } as unknown as Partial<Crop>,
      )).toBe(false);
    });

    it('accepts a comma decimal separator, as German input produces', () => {
      expect(unchanged(
        { expected_yield: 1.5 },
        { expected_yield: '1,5' } as unknown as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores the case a colour was written in', () => {
      expect(unchanged({ display_color: '#AABBCC' }, { display_color: '#aabbcc' })).toBe(false);
    });

    it('ignores the order cultivation types arrive in', () => {
      expect(unchanged(
        { cultivation_types: ['direct', 'pre'] } as Partial<Crop>,
        { cultivation_types: ['pre', 'direct'] } as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores a duplicated cultivation type', () => {
      expect(unchanged(
        { cultivation_types: ['direct'] } as Partial<Crop>,
        { cultivation_types: ['direct', 'direct'] } as Partial<Crop>,
      )).toBe(false);
    });

    it('treats the legacy single cultivation_type as the list form', () => {
      expect(unchanged(
        { cultivation_type: 'direct' } as Partial<Crop>,
        { cultivation_types: ['direct'] } as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores a blank supplier row the user never filled in', () => {
      expect(unchanged(
        {} as Partial<Crop>,
        { supplier_data: [{ supplier_name_input: '', packaging_sizes: [] }] } as unknown as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores the order supplier rows are listed in', () => {
      const a = { supplier_data: [{ supplier_id: 1 }, { supplier_id: 2 }] };
      const b = { supplier_data: [{ supplier_id: 2 }, { supplier_id: 1 }] };

      expect(unchanged(a as unknown as Partial<Crop>, b as unknown as Partial<Crop>)).toBe(false);
    });

    it('ignores a row carrying only a resolved supplier name, with nothing selected', () => {
      // supplier_name is the display name read back off a linked supplier, not
      // something the user types; on its own it is not a filled-in row.
      expect(unchanged(
        {} as Partial<Crop>,
        { supplier_data: [{ supplier_name: 'Bingenheimer' }] } as unknown as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores an all-empty seed rate map', () => {
      expect(unchanged(
        {} as Partial<Crop>,
        { seed_rate_by_cultivation: { direct: { value: null, unit: null } } } as unknown as Partial<Crop>,
      )).toBe(false);
    });

    it('ignores the key order of the seed rate map', () => {
      expect(unchanged(
        { seed_rate_by_cultivation: { a: { value: 1, unit: 'g' }, b: { value: 2, unit: 'g' } } } as unknown as Partial<Crop>,
        { seed_rate_by_cultivation: { b: { value: 2, unit: 'g' }, a: { value: 1, unit: 'g' } } } as unknown as Partial<Crop>,
      )).toBe(false);
    });
  });

  describe('edits it must not miss', () => {
    it('a changed number', () => {
      expect(unchanged({ growth_duration_days: 30 }, { growth_duration_days: 31 })).toBe(true);
      expect(unchanged({ growth_duration_pre_cultivation_days: 30 }, { growth_duration_pre_cultivation_days: 31 })).toBe(true);
      expect(unchanged({ growth_duration_direct_sowing_days: 30 }, { growth_duration_direct_sowing_days: null })).toBe(true);
    });

    it('a cultivation type added', () => {
      expect(unchanged(
        { cultivation_types: ['direct'] } as Partial<Crop>,
        { cultivation_types: ['direct', 'pre'] } as Partial<Crop>,
      )).toBe(true);
    });

    it('a supplier picked from the list', () => {
      expect(unchanged(
        {} as Partial<Crop>,
        { supplier_data: [{ supplier_id: 7 }] } as unknown as Partial<Crop>,
      )).toBe(true);
    });

    it('a supplier name typed in by hand', () => {
      expect(unchanged(
        {} as Partial<Crop>,
        { supplier_data: [{ supplier_name_input: 'Bingenheimer' }] } as unknown as Partial<Crop>,
      )).toBe(true);
    });

    it('supplier details entered without a supplier selected yet', () => {
      expect(unchanged(
        {} as Partial<Crop>,
        { supplier_data: [{ price: 4.5 }] } as unknown as Partial<Crop>,
      )).toBe(true);
    });

    it('a packaging size changed on a supplier row', () => {
      expect(unchanged(
        { supplier_data: [{ supplier_id: 1, packaging_sizes: [{ size_value: 10, size_unit: 'g' }] }] } as unknown as Partial<Crop>,
        { supplier_data: [{ supplier_id: 1, packaging_sizes: [{ size_value: 25, size_unit: 'g' }] }] } as unknown as Partial<Crop>,
      )).toBe(true);
    });

    it('detects clearing a zero package price and changing the offer currency', () => {
      const packageSize = { size_value: 100, size_unit: 'seeds' } as const;
      const offer = { supplier_id: 1, package_currency: 'GBP', packaging_sizes: [{ ...packageSize, price: '0.0000' }] };
      expect(unchanged({ supplier_data: [offer] }, {
        supplier_data: [{ ...offer, packaging_sizes: [{ ...packageSize, price: null }] }],
      })).toBe(true);
      expect(unchanged({ supplier_data: [offer] }, {
        supplier_data: [{ ...offer, package_currency: 'CHF' }],
      })).toBe(true);
      expect(unchanged({ supplier_data: [offer] }, {
        supplier_data: [{ ...offer, packaging_sizes: [{ ...packageSize, price: 0 }] }],
      })).toBe(false);
    });

    it('a seed rate value changed', () => {
      expect(unchanged(
        { seed_rate_by_cultivation: { direct: { value: 1, unit: 'g' } } } as unknown as Partial<Crop>,
        { seed_rate_by_cultivation: { direct: { value: 2, unit: 'g' } } } as unknown as Partial<Crop>,
      )).toBe(true);
    });
  });
});

describe('normalizeCropFormData', () => {
  it('drops an unparsable number rather than keeping the raw text', () => {
    const normalized = normalizeCropFormData(
      { growth_duration_days: 'abc' } as unknown as Partial<Crop>,
    );

    expect(normalized.growth_duration_days).toBeNull();
  });

  it('always yields the same key set, whatever the input holds', () => {
    const fromEmpty = Object.keys(normalizeCropFormData({})).sort();
    const fromFull = Object.keys(normalizeCropFormData({
      name: 'Salat', growth_duration_days: 30, display_color: '#fff',
    } as Partial<Crop>)).sort();

    expect(fromEmpty).toEqual(fromFull);
  });
});


describe('supplier seed statuses', () => {
  it('treats omitted legacy statuses as unknown', () => {
    expect(hasEffectiveCropFormChanges(
      { supplier_data: [{ supplier_id: 1 }] },
      { supplier_data: [{ supplier_id: 1, seed_status: 'unknown', seed_exemption_status: 'unknown' }] },
      testMeasurements(),
    )).toBe(false);
  });
  it.each(['seed_status', 'seed_exemption_status'] as const)('detects changes to %s', (field) => {
    expect(hasEffectiveCropFormChanges(
      { supplier_data: [{ supplier_id: 1 }] },
      { supplier_data: [{ supplier_id: 1, [field]: field === 'seed_status' ? 'organic' : 'approved' }] },
      testMeasurements(),
    )).toBe(true);
  });
});
