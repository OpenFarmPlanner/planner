import type { TFunction } from 'i18next';
import type { SpreadsheetTable } from '../crops/spreadsheetFile';
import { metricUnit } from '../utils/measurements';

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
 * Label keys and header aliases of the columns only a growing-area file has,
 * keyed by canonical field. Kept apart from the growing-area exchange so the
 * planting-plan import can use them without an import cycle.
 */
export const GROWING_AREA_ONLY_COLUMNS = {
  type: { labelKey: 'hierarchy:import.columns.type', aliases: ['type', 'area_type', 'kind'] },
  parent_id: { labelKey: 'hierarchy:import.columns.parentId', aliases: ['parent_id'] },
  length_m: { labelKey: 'hierarchy:columns.length', aliases: ['length', 'length_m'] },
  width_m: { labelKey: 'hierarchy:columns.width', aliases: ['width', 'width_m'] },
} as const;

export type GrowingAreaOnlyColumn = keyof typeof GROWING_AREA_ONLY_COLUMNS;

/** The heading of one of the columns above; files always hold metric values. */
export const growingAreaOnlyHeader = (t: TFunction, column: GrowingAreaOnlyColumn): string => (
  t(GROWING_AREA_ONLY_COLUMNS[column].labelKey, { unit: metricUnit('length', t) })
);

/** Every alias of the columns above with the field it names. */
export const growingAreaOnlyAliases = (): [string, GrowingAreaOnlyColumn][] => (
  (Object.keys(GROWING_AREA_ONLY_COLUMNS) as GrowingAreaOnlyColumn[]).flatMap(
    column => GROWING_AREA_ONLY_COLUMNS[column].aliases.map(
      (alias): [string, GrowingAreaOnlyColumn] => [alias, column],
    ),
  )
);

const normalizeHeader = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** Which growing-area-only column a header names, in any of the given languages. */
export function growingAreaOnlyColumns(translators: readonly TFunction[]): (header: string) => GrowingAreaOnlyColumn | null {
  const lookup = new Map<string, GrowingAreaOnlyColumn>(growingAreaOnlyAliases());
  for (const column of Object.keys(GROWING_AREA_ONLY_COLUMNS) as GrowingAreaOnlyColumn[]) {
    for (const t of translators) {
      lookup.set(normalizeHeader(growingAreaOnlyHeader(t, column)), column);
    }
  }
  return header => lookup.get(normalizeHeader(header)) ?? null;
}
