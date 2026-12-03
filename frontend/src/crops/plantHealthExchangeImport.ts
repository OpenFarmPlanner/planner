import type { PlantHealthSelection, PlantHealthSelections } from '../api/types';
import {
  CATALOGUE_IDENTITY_KEY, CROP_REF_KEY, PLANT_HEALTH_COLUMNS, PLANT_HEALTH_NAME_KEY, referenceKey,
} from './cropExchangeColumns';
import { cellOf, formulaIssues, textOf, type ExchangeIssue, type KeyedTable } from './cropExchangeImport';
import { parsePlantHealthNames, plantHealthNameKey, samePlantHealthNames } from './plantHealthExchange';
import { PLANT_HEALTH_STATE_LABELS, type PlantHealthState } from './spreadsheetColumns';
import type { SpreadsheetCell } from './spreadsheetTypes';

/**
 * Turns a culture's readable pest and disease cells (#2065) into the
 * `plant_health` import value. The source decides the state; an edited names
 * cell needs the source "own selection"; the related table only supplies the
 * catalogue identity of each listed name. See docs/crop-spreadsheet-import.md.
 */
export interface PlantHealthCultureCells {
  names: SpreadsheetCell;
  /** A state code, or the unrecognised text of the source cell. */
  state: string | null;
  /** Column keys of the two cells that hold a formula. */
  formulaFields: string[];
}

export interface PlantHealthImportInput {
  entries: Record<string, unknown>[];
  /** Per entry; null when the sheet has neither column. */
  cells: readonly (PlantHealthCultureCells | null)[];
  refs: readonly (string | null)[];
  rowNumbers: readonly number[];
  cultureTable: string;
  table?: KeyedTable;
  /** A portable export needs its entries table, or catalogue references would silently turn into private names. */
  requireTable: boolean;
}

interface HealthRow { name: string; identity: string | null; rowNumber: number; used: boolean }

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const isState = (value: string | null): value is PlantHealthState => value !== null && value in PLANT_HEALTH_STATE_LABELS;

function readRows(table: KeyedTable, known: ReadonlySet<string>, issues: ExchangeIssue[]): Map<string, HealthRow[]> {
  const rows = new Map<string, HealthRow[]>();
  issues.push(...formulaIssues(table, PLANT_HEALTH_COLUMNS));
  for (const { cells, rowNumber } of table.rows) {
    const ref = referenceKey(textOf(cellOf(table, cells, CROP_REF_KEY)), key => known.has(key));
    const name = textOf(cellOf(table, cells, PLANT_HEALTH_NAME_KEY));
    const identity = textOf(cellOf(table, cells, CATALOGUE_IDENTITY_KEY)).toLowerCase();
    const before = issues.length;
    if (!ref) issues.push({ code: 'missing_key', table: table.name, row: rowNumber });
    else if (!known.has(ref)) issues.push({ code: 'unknown_key', table: table.name, row: rowNumber, key: ref });
    if (!name) issues.push({ code: 'invalid_value', table: table.name, row: rowNumber, field: PLANT_HEALTH_NAME_KEY, value: '' });
    if (identity && !UUID.test(identity)) {
      issues.push({ code: 'invalid_value', table: table.name, row: rowNumber, field: CATALOGUE_IDENTITY_KEY, value: identity });
    }
    if (issues.length !== before) continue;
    rows.set(ref, [...rows.get(ref) ?? [], { name, identity: identity || null, rowNumber, used: false }]);
  }
  return rows;
}

/**
 * The listed names with the identity of a matching related row each. A name
 * that two different identities share is ambiguous unless every such row is
 * still listed, because the import cannot tell which one was removed.
 */
function resolveNames(
  names: readonly string[], rows: readonly HealthRow[], issue: (name: string) => void,
): PlantHealthSelection[] | null {
  const selections: PlantHealthSelection[] = [];
  let ambiguous = false;
  for (const key of new Set(names.map(plantHealthNameKey))) {
    const matching = rows.filter(row => plantHealthNameKey(row.name) === key);
    const listed = names.filter(name => plantHealthNameKey(name) === key);
    if (new Set(matching.map(row => row.identity)).size > 1 && listed.length < matching.length) {
      issue(listed[0]);
      ambiguous = true;
    }
  }
  if (ambiguous) return null;
  for (const name of names) {
    const row = rows.find(candidate => !candidate.used && plantHealthNameKey(candidate.name) === plantHealthNameKey(name));
    if (row) row.used = true;
    selections.push(row?.identity ? { name, catalogue_identity: row.identity } : { name });
  }
  return selections;
}

const cropLabel = (entry: Record<string, unknown>): string => (
  entry.variety ? `${String(entry.name)} – ${String(entry.variety)}` : String(entry.name)
);

/**
 * Sets `plant_health` on the entries whose cells state one and returns
 * blocking issues and warnings. A blank source with blank names changes
 * nothing, like any empty cell.
 */
export function applyPlantHealthCells(input: PlantHealthImportInput): { issues: ExchangeIssue[]; warnings: ExchangeIssue[] } {
  const { entries, cells, refs, rowNumbers, cultureTable, table, requireTable } = input;
  const issues: ExchangeIssue[] = [];
  if (table?.rows.length && !cells.some(Boolean)) {
    return { issues: [{ code: 'missing_column', table: cultureTable, field: 'plant_health_names' }], warnings: [] };
  }
  if (requireTable && !table && cells.some(Boolean)) {
    return { issues: [{ code: 'missing_table', table: 'plant_health' }], warnings: [] };
  }
  const indexByRef = new Map(refs.flatMap((ref, index) => (ref ? [[ref, index] as const] : [])));
  const rowsByRef = table ? readRows(table, new Set(indexByRef.keys()), issues) : new Map<string, HealthRow[]>();
  const names = cells.map((cell, index) => {
    if (!cell) return null;
    const parsed = parsePlantHealthNames(cell.names);
    if (!parsed) {
      issues.push({
        code: 'invalid_value', table: cultureTable, row: rowNumbers[index], field: 'plant_health_names', value: String(cell.names),
      });
    }
    return parsed;
  });
  const generalNames = new Map(entries.flatMap((entry, index) => (
    !entry.variety && names[index] ? [[plantHealthNameKey(String(entry.name)), names[index]] as const] : []
  )));

  cells.forEach((cell, index) => {
    const listed = names[index];
    if (!cell || !listed) return;
    const row = rowNumbers[index];
    for (const field of cell.formulaFields) issues.push({ code: 'formula_cell', table: cultureTable, row, field });
    if (cell.state !== null && !isState(cell.state)) {
      issues.push({ code: 'invalid_value', table: cultureTable, row, field: 'plant_health_state', value: cell.state });
      return;
    }
    const entry = entries[index];
    const related = rowsByRef.get(refs[index] ?? '') ?? [];
    if (cell.state && cell.state !== 'own') {
      const general = cell.state !== 'empty' && entry.variety ? generalNames.get(plantHealthNameKey(String(entry.name))) : undefined;
      const unchanged = !listed.length || samePlantHealthNames(listed, related.map(item => item.name))
        || (general !== undefined && samePlantHealthNames(listed, general));
      if (!unchanged) issues.push({ code: 'plant_health_edited', table: cultureTable, row, value: cell.state });
      related.forEach(item => { item.used = true; });
      entry.plant_health = cell.state === 'empty' ? { entries: [] } satisfies PlantHealthSelections : null;
      return;
    }
    if (!cell.state && !listed.length) return;
    const selections = resolveNames(listed, related, name => issues.push({
      code: 'plant_health_ambiguous', table: cultureTable, row, value: name, sheet: table?.name,
    }));
    if (selections) entry.plant_health = { entries: selections } satisfies PlantHealthSelections;
  });

  const warnings: ExchangeIssue[] = [];
  for (const [ref, rows] of rowsByRef) {
    for (const item of rows.filter(candidate => !candidate.used)) {
      warnings.push({
        code: 'plant_health_unlisted', table: table?.name ?? '', row: item.rowNumber, value: item.name,
        key: cropLabel(entries[indexByRef.get(ref) ?? 0] ?? {}),
      });
    }
  }
  return { issues, warnings };
}
