import type { CropSpecies } from '../api/types';

const NON_EPITHET_TOKENS = new Set([
  'sp', 'spp', 'spec', 'cf', 'aff', 'var', 'subsp', 'ssp',
  'convar', 'f', 'forma', 'cv', 'group', 'hybr', 'hybrid', 'x',
]);

const SCIENTIFIC_BINOMIAL_RE = /^([A-Za-z]+)(?:(?:\s+([×xX])\s+)|(?:\s+(×)(?=[A-Za-z]))|\s+)([A-Za-z][A-Za-z-]*)(.*)$/;
const INTERSPECIFIC_CROSS_RE = /^(?:×|[xX]\b)/;

export interface ParsedScientificName {
  genus: string;
  epithet: string;
  isHybrid: boolean;
  isPlainBinomial: boolean;
  binomialKey: string;
}

/**
 * Mirror of `crops.species_groups.parse_scientific_binomial`: extracts the
 * normalized genus + epithet (+ hybrid sign) and whether there are no
 * infraspecific parts or trailing tokens.
 */
export function parseScientificBinomial(raw: string | null | undefined): ParsedScientificName | null {
  const cleaned = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const match = SCIENTIFIC_BINOMIAL_RE.exec(cleaned);
  if (!match) return null;
  const genus = match[1].toLowerCase();
  const isHybrid = Boolean(match[2] || match[3]);
  const epithet = match[4].toLowerCase();
  const rest = (match[5] ?? '').trim();
  if (NON_EPITHET_TOKENS.has(genus) || NON_EPITHET_TOKENS.has(epithet)) return null;
  if (rest.startsWith('.') || (rest && INTERSPECIFIC_CROSS_RE.test(rest))) return null;
  const binomialKey = isHybrid ? `${genus} × ${epithet}` : `${genus} ${epithet}`;
  return {
    genus,
    epithet,
    isHybrid,
    isPlainBinomial: rest === '',
    binomialKey,
  };
}

export function scientificBinomialKey(raw: string | null | undefined): string | null {
  return parseScientificBinomial(raw)?.binomialKey ?? null;
}

export function isPlainScientificBinomial(raw: string | null | undefined): boolean {
  return Boolean(parseScientificBinomial(raw)?.isPlainBinomial);
}

/** Return the flagged species group whose binomial matches `scientificName`, if any. */
export function findSpeciesGroupForScientificName(
  scientificName: string | null | undefined,
  groups: readonly CropSpecies[],
): CropSpecies | null {
  const key = scientificBinomialKey(scientificName);
  if (!key) return null;
  return groups.find(
    (group) => group.is_species_group && scientificBinomialKey(group.scientific_name) === key,
  ) ?? null;
}

const normalizeMatchText = (value: string): string => (
  value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('de')
);

/** Return a flagged species group whose canonical name, translation, or alias matches `query`. */
export function findSpeciesGroupByName(
  query: string | null | undefined,
  groups: readonly CropSpecies[],
): CropSpecies | null {
  const normalized = normalizeMatchText(query ?? '');
  if (!normalized) return null;
  for (const group of groups) {
    if (!group.is_species_group) continue;
    const names = [
      group.name,
      group.display_name ?? '',
      group.scientific_name ?? '',
      ...(group.search_names ?? []),
    ];
    if (names.some((candidate) => candidate && normalizeMatchText(candidate) === normalized)) {
      return group;
    }
  }
  return null;
}
