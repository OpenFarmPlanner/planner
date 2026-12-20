import { describe, expect, it } from 'vitest';

import type { CropSpecies } from '../../api/types';
import {
  findSpeciesGroupByName,
  findSpeciesGroupForScientificName,
  isPlainScientificBinomial,
  parseScientificBinomial,
  scientificBinomialKey,
} from '../speciesGroups';

const makeGroup = (overrides: Partial<CropSpecies>): CropSpecies => ({
  id: 1,
  name: 'Tomate',
  display_name: 'Tomate',
  scientific_name: 'Solanum lycopersicum',
  status: 'published',
  is_species_group: true,
  search_names: ['Tomate', 'Tomato', 'Paradeiser'],
  ...overrides,
});

describe('parseScientificBinomial', () => {
  it('parses plain binomials and marks them plain', () => {
    expect(parseScientificBinomial('Solanum lycopersicum')).toEqual({
      genus: 'solanum',
      epithet: 'lycopersicum',
      isHybrid: false,
      isPlainBinomial: true,
      binomialKey: 'solanum lycopersicum',
    });
    expect(isPlainScientificBinomial('  Cucumis   sativus  ')).toBe(true);
  });

  it('extracts binomial key for subspecies, varieties, convar, cultivar quotes, and groups while rejecting plain flag', () => {
    const infraspecific = [
      ['Solanum lycopersicum var. cerasiforme', 'solanum lycopersicum'],
      ['Lactuca sativa var. capitata', 'lactuca sativa'],
      ['Brassica oleracea var. capitata f. alba', 'brassica oleracea'],
      ['Brassica oleracea convar. botrytis', 'brassica oleracea'],
      ['Beta vulgaris subsp. vulgaris', 'beta vulgaris'],
      ['Beta vulgaris ssp. vulgaris', 'beta vulgaris'],
      ["Solanum lycopersicum 'San Marzano'", 'solanum lycopersicum'],
      ['Solanum lycopersicum (Beefsteak Group)', 'solanum lycopersicum'],
    ] as const;
    for (const [scientific, expectedKey] of infraspecific) {
      expect(scientificBinomialKey(scientific)).toBe(expectedKey);
      expect(isPlainScientificBinomial(scientific)).toBe(false);
    }
  });

  it('keeps the hybrid sign as part of the binomial key', () => {
    expect(parseScientificBinomial('Fragaria × ananassa')).toEqual({
      genus: 'fragaria',
      epithet: 'ananassa',
      isHybrid: true,
      isPlainBinomial: true,
      binomialKey: 'fragaria × ananassa',
    });
    expect(scientificBinomialKey('Fragaria x ananassa')).toBe('fragaria × ananassa');
    expect(scientificBinomialKey('Fragaria ×ananassa')).toBe('fragaria × ananassa');
    expect(scientificBinomialKey('Fragaria × ananassa var. alba')).toBe('fragaria × ananassa');
    expect(isPlainScientificBinomial('Fragaria × ananassa var. alba')).toBe(false);
  });

  it('rejects genus-only, sp./spp., and interspecific crosses', () => {
    expect(parseScientificBinomial('')).toBeNull();
    expect(parseScientificBinomial('Solanum')).toBeNull();
    expect(parseScientificBinomial('Solanum sp.')).toBeNull();
    expect(parseScientificBinomial('Solanum spp.')).toBeNull();
    expect(parseScientificBinomial('Cucurbita maxima × Cucurbita moschata')).toBeNull();
    expect(parseScientificBinomial('Cucurbita maxima x Cucurbita moschata')).toBeNull();
  });
});

describe('species group matching helpers', () => {
  const tomatoGroup = makeGroup({ id: 79, name: 'Tomate', scientific_name: 'Solanum lycopersicum' });
  const unflaggedBeta = makeGroup({
    id: 50,
    name: 'Rübe',
    scientific_name: 'Beta vulgaris',
    is_species_group: false,
  });

  it('finds a flagged species group by scientific name and ignores unflagged species', () => {
    expect(findSpeciesGroupForScientificName('Solanum lycopersicum var. cerasiforme', [tomatoGroup, unflaggedBeta]))
      .toEqual(tomatoGroup);
    expect(findSpeciesGroupForScientificName('Beta vulgaris subsp. vulgaris', [tomatoGroup, unflaggedBeta]))
      .toBeNull();
  });

  it('matches flagged species group by canonical name, display name, synonym, or scientific name', () => {
    expect(findSpeciesGroupByName('tomate', [tomatoGroup, unflaggedBeta])).toEqual(tomatoGroup);
    expect(findSpeciesGroupByName('Paradeiser', [tomatoGroup, unflaggedBeta])).toEqual(tomatoGroup);
    expect(findSpeciesGroupByName('Solanum lycopersicum', [tomatoGroup, unflaggedBeta])).toEqual(tomatoGroup);
    expect(findSpeciesGroupByName('Rübe', [tomatoGroup, unflaggedBeta])).toBeNull();
  });
});
