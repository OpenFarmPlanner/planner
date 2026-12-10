import { describe, expect, it } from 'vitest';

import type { PlantFamily } from '../api/types';
import {
  buildPlantFamilyCatalog,
  buildPlantFamilyFilterOptions,
  filterPlantFamilyOptions,
  getPlantFamilyName,
  isBotanicalFamilyKey,
  resolveEffectiveRotationBreakYears,
} from '../crops/plantFamilies';

const FAMILIES: PlantFamily[] = [
  {
    botanical_name: 'Solanaceae',
    display_name: 'Nachtschattengewächse',
    translations: { de: 'Nachtschattengewächse', en: 'Nightshade family', nl: 'Nachtschadefamilie' },
    default_rotation_break_years: 3,
    is_common: true,
  },
  {
    botanical_name: 'Brassicaceae',
    display_name: 'Kreuzblütler',
    translations: { de: 'Kreuzblütler', en: 'Cabbage family', nl: 'Kruisbloemenfamilie' },
    default_rotation_break_years: 4,
    is_common: true,
  },
  {
    botanical_name: 'Poaceae',
    display_name: 'Süßgräser',
    translations: { de: 'Süßgräser' },
    default_rotation_break_years: null,
    is_common: true,
  },
  {
    botanical_name: 'Aizoaceae',
    display_name: 'Mittagsblumengewächse',
    translations: { de: 'Mittagsblumengewächse', en: 'Ice plant family', nl: 'IJskruidfamilie' },
    default_rotation_break_years: null,
    is_common: true,
  },
  {
    botanical_name: 'Acanthaceae',
    display_name: 'Acanthaceae',
    translations: {},
    default_rotation_break_years: null,
    is_common: false,
  },
  {
    botanical_name: 'Polypodiaceae',
    display_name: 'Tüpfelfarngewächse',
    translations: { de: 'Tüpfelfarngewächse', en: 'Polypody family', nl: 'Eikvarenfamilie' },
    default_rotation_break_years: null,
    is_common: false,
  },
];

describe('plant family names', () => {
  it('uses the attested label in the UI language and falls back directly to the scientific name without English clutter', () => {
    expect(getPlantFamilyName(FAMILIES[1], 'de-AT')).toBe('Kreuzblütler');
    expect(getPlantFamilyName(FAMILIES[1], 'en')).toBe('Cabbage family');
    expect(getPlantFamilyName(FAMILIES[3], 'nl')).toBe('IJskruidfamilie');
    // Missing translation in requested language falls back to botanical name, never another locale.
    expect(getPlantFamilyName(FAMILIES[2], 'en')).toBe('Poaceae');
    expect(getPlantFamilyName(FAMILIES[2], 'nl')).toBe('Poaceae');
    expect(getPlantFamilyName(FAMILIES[4], 'nl')).toBe('Acanthaceae');
  });

  it('sorts common families first, then remaining vascular families alphabetically, keeping unknown keys readable', () => {
    const catalog = buildPlantFamilyCatalog(FAMILIES, 'de');

    expect(catalog.hasMixedCommonGroups).toBe(true);
    expect(catalog.families.map((family) => family.botanical_name)).toEqual([
      'Brassicaceae',
      'Aizoaceae',
      'Solanaceae',
      'Poaceae',
      'Acanthaceae',
      'Polypodiaceae',
    ]);
    expect(catalog.getName('Brassicaceae')).toBe('Kreuzblütler');
    expect(catalog.getName('Rosaceae')).toBe('Rosaceae');
    expect(catalog.getName(null)).toBe('');
  });

  it('searches across scientific names, active local labels, and attested vernacular labels with no duplicates', () => {
    const catalog = buildPlantFamilyCatalog(FAMILIES, 'nl');

    expect(
      filterPlantFamilyOptions(catalog.families, 'aizo', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Aizoaceae']);
    expect(
      filterPlantFamilyOptions(catalog.families, 'ijskruid', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Aizoaceae']);
    expect(
      filterPlantFamilyOptions(catalog.families, 'ice plant', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Aizoaceae']);
    expect(
      filterPlantFamilyOptions(catalog.families, 'polypodi', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Polypodiaceae']);
    expect(
      filterPlantFamilyOptions(catalog.families, 'eikvaren', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Polypodiaceae']);
    expect(
      filterPlantFamilyOptions(catalog.families, 'acanth', catalog, 'nl').map((f) => f.botanical_name),
    ).toEqual(['Acanthaceae']);
  });

  it('builds filter options with botanical values and localized labels', () => {
    const catalog = buildPlantFamilyCatalog(FAMILIES, 'en');

    expect(buildPlantFamilyFilterOptions(['Solanaceae', 'Brassicaceae', 'Acanthaceae'], catalog, 'en')).toEqual([
      { value: 'Acanthaceae', label: 'Acanthaceae' },
      { value: 'Brassicaceae', label: 'Cabbage family' },
      { value: 'Solanaceae', label: 'Nightshade family' },
    ]);
  });
});

describe('resolveEffectiveRotationBreakYears', () => {
  const catalog = buildPlantFamilyCatalog(FAMILIES, 'de');

  it('prefers the own break, zero included', () => {
    expect(resolveEffectiveRotationBreakYears(6, 'Brassicaceae', catalog)).toBe(6);
    expect(resolveEffectiveRotationBreakYears(0, 'Brassicaceae', catalog)).toBe(0);
    expect(resolveEffectiveRotationBreakYears(0, 'Aizoaceae', catalog)).toBe(0);
  });

  it('falls back to the family default, otherwise null (unknown, never 0)', () => {
    expect(resolveEffectiveRotationBreakYears(null, 'Brassicaceae', catalog)).toBe(4);
    expect(resolveEffectiveRotationBreakYears(undefined, 'Poaceae', catalog)).toBeNull();
    expect(resolveEffectiveRotationBreakYears(null, 'Aizoaceae', catalog)).toBeNull();
    expect(resolveEffectiveRotationBreakYears(null, null, catalog)).toBeNull();
  });
});

describe('isBotanicalFamilyKey', () => {
  it('accepts botanical family names only', () => {
    expect(isBotanicalFamilyKey('Brassicaceae')).toBe(true);
    expect(isBotanicalFamilyKey('Aizoaceae')).toBe(true);
    expect(isBotanicalFamilyKey('Kreuzblütler')).toBe(false);
    expect(isBotanicalFamilyKey('brassicaceae')).toBe(false);
    expect(isBotanicalFamilyKey('')).toBe(false);
    expect(isBotanicalFamilyKey(undefined)).toBe(false);
  });
});
