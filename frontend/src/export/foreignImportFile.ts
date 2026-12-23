import type { TFunction } from 'i18next';
import type { SpreadsheetTable } from '../crops/spreadsheetFile';

/** Error codes of a file that belongs elsewhere, instead of a readable list. */
export const FOREIGN_FILE_CODES = {
  growingAreas: 'growing_areas_file',
  plantingPlans: 'planting_plans_file',
  projectExport: 'project_export_file',
} as const;

/**
 * Whether the tables are a whole-project export (project settings). Its column
 * map holds the untranslated domain and field keys, so this works for every
 * export language.
 */
export function isProjectExport(tables: readonly SpreadsheetTable[]): boolean {
  return tables.some(table => ['project', 'planting_plan'].every(domain => table.rows.some(
    row => row[1] === domain && row[4] === 'id',
  )));
}

/**
 * Columns only a growing-area file has. Kept apart from the growing-area
 * exchange so the planting-plan import can use them without an import cycle.
 */
const GROWING_AREA_ONLY_COLUMNS = {
  type: { labelKey: 'hierarchy:import.columns.type', aliases: ['type', 'area_type', 'kind'] },
  parentId: { labelKey: 'hierarchy:import.columns.parentId', aliases: ['parent_id'] },
  length: { labelKey: 'hierarchy:columns.length', aliases: ['length', 'length_m'] },
  width: { labelKey: 'hierarchy:columns.width', aliases: ['width', 'width_m'] },
} as const;

type GrowingAreaOnlyColumn = keyof typeof GROWING_AREA_ONLY_COLUMNS;

const normalizeHeader = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** Which growing-area-only column a header names, in any of the given languages. */
export function growingAreaOnlyColumns(translators: readonly TFunction[]): (header: string) => GrowingAreaOnlyColumn | null {
  const lookup = new Map<string, GrowingAreaOnlyColumn>();
  for (const [column, { labelKey, aliases }] of Object.entries(GROWING_AREA_ONLY_COLUMNS) as [
    GrowingAreaOnlyColumn, (typeof GROWING_AREA_ONLY_COLUMNS)[GrowingAreaOnlyColumn],
  ][]) {
    for (const alias of [...aliases, ...translators.map(t => String(t(labelKey)))]) {
      lookup.set(normalizeHeader(alias), column);
    }
  }
  return header => lookup.get(normalizeHeader(header)) ?? null;
}
