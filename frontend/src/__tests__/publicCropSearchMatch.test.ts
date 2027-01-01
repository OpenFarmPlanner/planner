import { describe, expect, it } from 'vitest';
import type { PublicCrop } from '../api/types';
import { buildCropHierarchy } from '../crops/cropHierarchy';
import {
  getPublicCropSynonymHints,
  normalizePublicCropSearchQuery,
  publicCropMatchesSearchQuery,
} from '../crops/publicCropSearchMatch';

function makeCrop(overrides: Partial<PublicCrop>): PublicCrop {
  return {
    id: 1,
    status: 'published',
    name: 'Karotte',
    variety: '',
    version: 1,
    ...overrides,
  };
}

describe('publicCropMatchesSearchQuery', () => {
  const carrot = makeCrop({
    id: 10,
    name: 'Carrot',
    display_name: 'Karotte',
    crop_species_name: 'Karotte',
    crop_species_canonical_name: 'Carrot',
    crop_species_scientific_name: 'Daucus carota',
    crop_species_search_names: ['Karotte', 'Möhre', 'Mohrrübe', 'Carrot', 'Daucus carota'],
    crop_family: 'Apiaceae',
    crop_family_display_name: 'Doldenblütler',
    eppo_code: 'DAUCA',
  });
  const carrotVariety = makeCrop({
    id: 11,
    name: 'Carrot',
    variety: 'Nantaise',
    display_name: 'Karotte',
    crop_species_search_names: ['Karotte', 'Möhre', 'Carrot', 'Daucus carota'],
    eppo_code: 'DAUCA',
  });
  const cauliflower = makeCrop({
    id: 20,
    name: 'Cauliflower',
    display_name: 'Karfiol',
    crop_species_search_names: ['Karfiol', 'Blumenkohl', 'Cauliflower', 'Brassica oleracea var. botrytis'],
    crop_family: 'Brassicaceae',
    eppo_code: 'BRSOK',
  });
  const beetroot = makeCrop({
    id: 30,
    name: 'Beetroot',
    display_name: 'Rote Rübe',
    crop_species_search_names: ['Rote Rübe', 'Rote Bete', 'Randen', 'Beetroot'],
    crop_family: 'Amaranthaceae',
    eppo_code: 'BEAVA',
  });
  const leek = makeCrop({
    id: 40,
    name: 'Leek',
    display_name: 'Lauch',
    crop_species_search_names: ['Lauch', 'Porree', 'Leek'],
    crop_family: 'Amaryllidaceae',
    eppo_code: 'ALLPO',
  });

  it('matches every entry when the search query is empty or whitespace', () => {
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery(''))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('   '))).toBe(true);
  });

  it.each([
    ['Möhre', carrot],
    ['mohre', carrot],
    ['Blumenkohl', cauliflower],
    ['Rote Bete', beetroot],
    ['rote rube', beetroot],
    ['Porree', leek],
  ])('matches synonym %s via crop_species_search_names', (query, entry) => {
    const normalized = normalizePublicCropSearchQuery(query);
    expect(publicCropMatchesSearchQuery(entry, normalized)).toBe(true);
  });

  it('matches botanical and localized plant family names', () => {
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('Apiaceae'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('Doldenblütler'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('doldenblutler'))).toBe(true);
    expect(publicCropMatchesSearchQuery(cauliflower, normalizePublicCropSearchQuery('Kreuzblütler'), {
      getPlantFamilyName: (family) => (family === 'Brassicaceae' ? 'Kreuzblütler' : ''),
    })).toBe(true);
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('Solanaceae'))).toBe(false);
  });

  it('matches EPPO codes with diacritic folding and rejects partial multi-word EPPO tokens', () => {
    const cucumber = makeCrop({
      id: 50,
      name: 'Schlangengurke',
      eppo_code: 'CUMSA',
      crop_species_search_names: ['Schlangengurke', 'Slicing cucumber'],
    });

    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('DAUCA'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrot, normalizePublicCropSearchQuery('dauca'))).toBe(true);
    expect(publicCropMatchesSearchQuery(cucumber, normalizePublicCropSearchQuery('cümşa'))).toBe(true);
    expect(publicCropMatchesSearchQuery(cucumber, normalizePublicCropSearchQuery('qqq cumsa'))).toBe(true);
    expect(publicCropMatchesSearchQuery(cucumber, normalizePublicCropSearchQuery('qqq msa'))).toBe(false);
    expect(publicCropMatchesSearchQuery(cucumber, normalizePublicCropSearchQuery('DAUCA'))).toBe(false);
  });

  it('matches variety names and combined species + variety queries', () => {
    expect(publicCropMatchesSearchQuery(carrotVariety, normalizePublicCropSearchQuery('Nantaise'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrotVariety, normalizePublicCropSearchQuery('Karotte Nantaise'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrotVariety, normalizePublicCropSearchQuery('Möhre Nantaise'))).toBe(true);
    expect(publicCropMatchesSearchQuery(carrotVariety, normalizePublicCropSearchQuery('Möhre Roma'))).toBe(false);
  });
});

describe('getPublicCropSynonymHints', () => {
  const carrot = makeCrop({ id: 1, crop_species: 7, crop_species_search_names: ['Karotte', 'Möhre', 'Daucus carota'] });
  const nantaise = makeCrop({ ...carrot, id: 2, variety: 'Nantaise' });
  const hints = (query: string): string[] => (
    [...getPublicCropSynonymHints(buildCropHierarchy([carrot, nantaise]), query).values()]
  );

  it.each([
    ['mohre', ['Möhre']],
    ['daucus', ['Daucus carota']],
    ['nantaise mohre', ['Möhre']],
    ['karotte', []],
    ['nantaise', []],
    ['apiaceae', []],
    ['', []],
  ])('reports the species name behind "%s" (#3470)', (query, expected) => {
    expect(hints(query)).toEqual(expected);
  });
});
