import { describe, expect, it } from 'vitest';
import {
  buildCropHierarchy,
  findSpeciesCrop,
  withGroupGeneralCrops,
  withGroupSiblingCrops,
} from '../crops/cropHierarchy';
import type { Crop } from '../api/types';

describe('buildCropHierarchy', () => {
  it('keeps legacy extra general crops out of the variety rows', () => {
    const rows = buildCropHierarchy([
      { id: 1, name: 'Tomato', crop_species: 10, variety: '' },
      { id: 2, name: 'Tomato (2)', crop_species: 10, variety: '' },
      { id: 3, name: 'Tomato', crop_species: 10, variety: 'Roma' },
    ]);
    expect(rows.filter((row) => row.kind === 'variety').map((row) => row.crop?.id)).toEqual([3]);
    expect(rows.find((row) => row.crop?.id === 2)?.parentId).toBeNull();
    expect(rows.find((row) => row.crop?.id === 2)?.kind).toBe('species');
  });

  it('groups general crop entries and varieties under the same species', () => {
    const crops: Crop[] = [
      { id: 1, name: 'Tomato', crop_species: 10, variety: '', growth_duration_pre_cultivation_days: 70 },
      { id: 2, name: 'Tomato', crop_species: 10, variety: 'Roma QA' },
      { id: 3, name: 'Tomato', crop_species: 10, variety: 'Moneymaker' },
      { id: 4, name: 'Carrot', crop_species: 20, variety: 'Nantaise' },
    ];

    const rows = buildCropHierarchy(crops);

    expect(rows.map((row) => [row.kind, row.label, row.parentId])).toEqual([
      ['species', 'Tomato', null],
      ['variety', 'Roma QA', 'species:species:10'],
      ['variety', 'Moneymaker', 'species:species:10'],
      ['species', 'Carrot', null],
      ['variety', 'Nantaise', 'species:species:20'],
    ]);
    expect(rows.find((row) => row.label === 'Tomato')?.crop?.id).toBe(1);

    // Carrot has no dedicated general (variety-less) entry — its species row
    // must not fall back to displaying/selecting Carrot's only variety as if
    // it were also the general entry (that would show crop id 4 twice:
    // once as the species node, once as its own variety row).
    const carrotSpeciesRow = rows.find((row) => row.kind === 'species' && row.label === 'Carrot');
    expect(carrotSpeciesRow?.hasGeneralEntry).toBe(false);
    expect(carrotSpeciesRow?.crop).toBeNull();
    const carrotVarietyRows = rows.filter((row) => row.kind === 'variety' && row.speciesKey === carrotSpeciesRow?.speciesKey);
    expect(carrotVarietyRows).toHaveLength(1);
    expect(carrotVarietyRows[0]?.crop?.id).toBe(4);
  });

  it('finds the general crop record for a variety', () => {
    const general: Crop = { id: 1, name: 'Tomato', crop_species: 10, variety: '', growth_duration_pre_cultivation_days: 70 };
    const variety: Crop = { id: 2, name: 'Tomato', crop_species: 10, variety: 'Roma QA' };

    expect(findSpeciesCrop(variety, [variety, general])).toBe(general);
  });

  it('groups and finds a general crop by general_crop id even without a crop_species (#3387)', () => {
    const general: Crop = { id: 11, name: 'Mangold', crop_species: null, variety: '', growth_duration_pre_cultivation_days: 50 };
    const variety: Crop = { id: 12, name: 'Mangold', crop_species: null, general_crop: 11, variety: 'Bright Lights' };
    const renamedVariety: Crop = { id: 13, name: 'Stielmangold', crop_species: null, general_crop: 11, variety: 'Lucullus' };

    expect(findSpeciesCrop(variety, [variety, general])).toBe(general);
    expect(findSpeciesCrop(renamedVariety, [renamedVariety, general])).toBe(general);

    const rows = buildCropHierarchy([general, variety, renamedVariety]);
    const speciesRow = rows.find((row) => row.kind === 'species');
    expect(speciesRow?.crop).toBe(general);
    expect(rows.filter((row) => row.kind === 'variety').map((row) => [row.crop?.id, row.parentId])).toEqual([
      [12, speciesRow?.id],
      [13, speciesRow?.id],
    ]);
    expect(withGroupGeneralCrops([renamedVariety], [general, variety, renamedVariety])).toEqual([
      renamedVariety,
      general,
    ]);
    expect(withGroupSiblingCrops([renamedVariety], [general, variety, renamedVariety])).toEqual([
      general,
      variety,
      renamedVariety,
    ]);
  });
});

describe('withGroupGeneralCrops', () => {
  const general: Crop = { id: 1, name: 'Pfefferoni', crop_species: 10, variety: '', growth_duration_pre_cultivation_days: 60 };
  const variety: Crop = { id: 2, name: 'Pfefferoni', crop_species: 10, variety: 'Milder Spiral' };
  const otherCrop: Crop = { id: 3, name: 'Carrot', crop_species: 20, variety: 'Nantaise' };
  const allCrops = [general, variety, otherCrop];

  it('keeps the Kultur of a group whose variety matched the search', () => {
    // Searching for "spir" only matches the Sorte, but its Kultur has to stay
    // in the list or the tree row for it has no data of its own to show.
    const result = withGroupGeneralCrops([variety], allCrops);

    expect(result).toContain(variety);
    expect(result).toContain(general);
    const rows = buildCropHierarchy(result);
    const speciesRow = rows.find((row) => row.kind === 'species');
    expect(speciesRow?.crop).toBe(general);
    expect(speciesRow?.hasGeneralEntry).toBe(true);
  });

  it('does not pull in Kulturen of groups that had no match at all', () => {
    const result = withGroupGeneralCrops([variety], allCrops);

    expect(result).not.toContain(otherCrop);
  });

  it('leaves a match list that already has its Kultur untouched', () => {
    const result = withGroupGeneralCrops([general, variety], allCrops);

    expect(result).toEqual([general, variety]);
  });

  it('adds nothing when nothing matched, so the empty state still shows', () => {
    expect(withGroupGeneralCrops([], allCrops)).toEqual([]);
  });

  it('groups free-text crops without a species by name', () => {
    const freeGeneral: Crop = { id: 4, name: 'Tomate', variety: '' };
    const freeVariety: Crop = { id: 5, name: 'Tomate', variety: 'Matina' };

    const result = withGroupGeneralCrops([freeVariety], [freeGeneral, freeVariety]);

    expect(result).toContain(freeGeneral);
  });
});

describe('withGroupSiblingCrops', () => {
  const general: Crop = { id: 1, name: 'Karotte', crop_species: 10, variety: '' };
  const nantaise: Crop = { id: 2, name: 'Karotte', crop_species: 10, variety: 'Nantaise' };
  const rodelika: Crop = { id: 3, name: 'Karotte', crop_species: 10, variety: 'Rodelika' };
  const otherCrop: Crop = { id: 4, name: 'Zwiebel', crop_species: 20, variety: '' };
  const allCrops = [general, nantaise, rodelika, otherCrop];

  it('shows every Sorte of a group one of its Sorten matched', () => {
    const result = withGroupSiblingCrops([rodelika], allCrops);

    expect(result).toEqual([general, nantaise, rodelika]);
  });

  it('leaves groups without a match out', () => {
    const result = withGroupSiblingCrops([general], allCrops);

    expect(result).not.toContain(otherCrop);
  });

  it('never widens past the set it is given', () => {
    // The other filters already dropped `nantaise`, so a hit on its group must
    // not bring it back.
    const result = withGroupSiblingCrops([rodelika], [general, rodelika, otherCrop]);

    expect(result).toEqual([general, rodelika]);
  });

  it('returns nothing for an empty match list', () => {
    expect(withGroupSiblingCrops([], allCrops)).toEqual([]);
  });
});

describe('buildCropHierarchy sort order (#3318)', () => {
  // Load order as the API delivers it: by the contributed name and variety.
  const entry = (id: number, name: string, shown: string, species: number, variety = '') => (
    { id, name, display_name: shown, crop_species: species, variety }
  );
  const loaded = [
    entry(1, 'Buschbohne', 'Buschbohne', 1),
    entry(2, 'Carrot', 'Karotte', 2, 'Sorte 10'),
    entry(3, 'Carrot', 'Karotte', 2, 'Sorte 2'),
    entry(4, 'Kartoffel', 'Kartoffel', 3),
    entry(5, 'Karfiol', 'Karfiol', 4),
    entry(6, 'Ui', 'Zwiebel', 5),
    entry(7, 'Weißkraut', 'Weißkraut', 6),
    entry(8, 'Ölrettich', 'Ölrettich', 7),
  ];
  const labels = (rows: ReturnType<typeof buildCropHierarchy>) => rows.map((row) => row.label);

  it('sorts species by the displayed name and varieties by their name', () => {
    expect(labels(buildCropHierarchy(loaded, 'de'))).toEqual([
      'Buschbohne', 'Karfiol', 'Karotte', 'Sorte 2', 'Sorte 10', 'Kartoffel', 'Ölrettich',
      'Weißkraut', 'Zwiebel',
    ]);
  });

  it('uses the rules of the given language', () => {
    const crops = [entry(1, 'a', 'Zucchini', 1), entry(2, 'b', 'Ärt', 2)];
    expect(labels(buildCropHierarchy(crops, 'de'))).toEqual(['Ärt', 'Zucchini']);
    expect(labels(buildCropHierarchy(crops, 'sv'))).toEqual(['Zucchini', 'Ärt']);
  });

  it('keeps the load order without a language, as My crops uses it', () => {
    expect(labels(buildCropHierarchy(loaded))).toEqual([
      'Buschbohne', 'Karotte', 'Sorte 10', 'Sorte 2', 'Kartoffel', 'Karfiol', 'Zwiebel',
      'Weißkraut', 'Ölrettich',
    ]);
  });
});
