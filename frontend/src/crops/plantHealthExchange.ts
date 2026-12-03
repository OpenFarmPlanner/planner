import type { Crop, PlantHealthSelection } from '../api/types';
import { LIST_CELL_SEPARATOR, type PlantHealthState } from './spreadsheetColumns';
import { getEffectiveCropValue } from './varietyValueSource';

/**
 * Readable pest and disease entries in crop spreadsheets (#2065): one names
 * cell (`Blattläuse; Mehltau`) and one source cell per culture. Catalogue
 * identities travel in a related table, see docs/crop-spreadsheet-import.md.
 */
export const PLANT_HEALTH_NAMES_KEY = 'plant_health_names';
export const PLANT_HEALTH_STATE_KEY = 'plant_health_state';

export interface ExportedPlantHealth {
  state: PlantHealthState;
  /** The effective entries: the crop's own, or those a variety inherits. */
  entries: PlantHealthSelection[];
}

/** The state and effective entries a crop exports, or null when they were not loaded. */
export function exportedPlantHealth(crop: Partial<Crop>): ExportedPlantHealth | null {
  if (crop.plant_health === undefined) return null;
  if (crop.plant_health) {
    return { state: crop.plant_health.entries.length ? 'own' : 'empty', entries: crop.plant_health.entries };
  }
  if (crop.general_crop == null) return { state: 'unspecified', entries: [] };
  return { state: 'inherited', entries: getEffectiveCropValue(crop, 'plant_health')?.entries ?? [] };
}

/** Names that would otherwise split, lose whitespace or look quoted are written as JSON strings. */
const needsQuotes = (name: string): boolean => (
  /[;"\\\r\n\u2028\u2029]/.test(name) || name.trim() !== name || name === ''
);

/** `Blattläuse; "Rost; Weißfleckigkeit"`, or null without names. */
export function formatPlantHealthNames(names: readonly string[]): string | null {
  if (!names.length) return null;
  return names.map(name => (needsQuotes(name) ? JSON.stringify(name) : name)).join(LIST_CELL_SEPARATOR);
}

const isSeparator = (char: string): boolean => /[;\r\n\u2028\u2029]/.test(char);

/**
 * The names of a cell, split at `;` and line breaks. A name that starts with
 * `"` is a JSON string, so it can hold separators, quotes and line breaks; a
 * quote inside an unquoted name is literal. Returns null for a broken quote.
 */
export function parsePlantHealthNames(value: unknown): string[] | null {
  if (value === null || value === undefined) return [];
  const text = String(value);
  const names: string[] = [];
  let index = 0;
  while (index <= text.length) {
    while (index < text.length && /\s/.test(text[index]) && !isSeparator(text[index])) index += 1;
    if (text[index] === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (end >= text.length) return null;
      let name: unknown;
      try {
        name = JSON.parse(text.slice(index, end + 1));
      } catch {
        return null;
      }
      index = end + 1;
      while (index < text.length && !isSeparator(text[index])) {
        if (!/\s/.test(text[index])) return null;
        index += 1;
      }
      if (typeof name === 'string' && name.trim()) names.push(name);
    } else {
      let end = index;
      while (end < text.length && !isSeparator(text[end])) end += 1;
      const name = text.slice(index, end).trim();
      if (name) names.push(name);
      index = end;
    }
    index += 1;
  }
  return names;
}

/** How names are compared between a cell and the related table: spacing and case do not matter. */
export const plantHealthNameKey = (name: string): string => (
  name.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase()
);

/** Whether two name lists hold the same names, in any order. */
export function samePlantHealthNames(left: readonly string[], right: readonly string[]): boolean {
  const sorted = (names: readonly string[]) => names.map(plantHealthNameKey).sort().join('\u0000');
  return left.length === right.length && sorted(left) === sorted(right);
}
