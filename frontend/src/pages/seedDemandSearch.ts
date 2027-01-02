/**
 * Search, filter and sort rules of the Seed demand page, shared by the table,
 * the cards and the export. Search and filter rules: `docs/search.md`.
 */
import type { SeedDemand } from '../api/types';
import type { TableSort } from '../crop-library/moderationSort';
import { formatCropDisplayName, getCropDisplayName, getCropVariety } from '../crops/cropDisplay';
import { matchTermsWithSynonyms, type SynonymMatch } from '../search/synonymMatch';

export type SeedDemandSortColumn = 'crop' | 'supplier';
export type SeedDemandSort = TableSort<SeedDemandSortColumn>;

export const DEFAULT_SEED_DEMAND_SORT: SeedDemandSort = { column: 'crop', direction: 'asc' };

export const SEED_DEMAND_SORT_OPTIONS = {
  cropAsc: DEFAULT_SEED_DEMAND_SORT,
  cropDesc: { column: 'crop', direction: 'desc' },
  supplierAsc: { column: 'supplier', direction: 'asc' },
  supplierDesc: { column: 'supplier', direction: 'desc' },
} as const satisfies Record<string, SeedDemandSort>;

export type SeedDemandSortKey = keyof typeof SEED_DEMAND_SORT_OPTIONS;

export const getSeedDemandSortKey = ({ column, direction }: SeedDemandSort): SeedDemandSortKey => (
  `${column}${direction === 'asc' ? 'Asc' : 'Desc'}`
);

export interface SeedDemandSupplierRef {
  id: number;
  name: string;
}

export interface SeedDemandFilters {
  suppliers: SeedDemandSupplierRef[];
  /** Rows without an effective supplier; combines with `suppliers` as OR. */
  withoutSupplier: boolean;
  incompleteOnly: boolean;
}

export const EMPTY_SEED_DEMAND_FILTERS: SeedDemandFilters = {
  suppliers: [],
  withoutSupplier: false,
  incompleteOnly: false,
};

export type SeedDemandFilterGroup = 'supplier' | 'incomplete';

export const getActiveSeedDemandFilterGroups = (filters: SeedDemandFilters): SeedDemandFilterGroup[] => [
  ...(filters.suppliers.length > 0 || filters.withoutSupplier ? ['supplier' as const] : []),
  ...(filters.incompleteOnly ? ['incomplete' as const] : []),
];

/** The supplier a row's demand is ordered from: the selected one, or the only one. */
export function getEffectiveSupplier(row: SeedDemand): SeedDemandSupplierRef | null {
  const options = row.supplier_options ?? [];
  const option = options.find((item) => item.supplier_id === row.selected_supplier_id)
    ?? (options.length === 1 ? options[0] : undefined);
  return option ? { id: option.supplier_id, name: option.supplier_name } : null;
}

export const isIncompleteSeedDemandRow = (row: SeedDemand): boolean => (
  row.required_amount_value === null
  || row.required_amount_unit === null
  || !getEffectiveSupplier(row)
  || !row.package_suggestion?.selection.length
);

export function matchesSeedDemandFilters(row: SeedDemand, filters: SeedDemandFilters): boolean {
  if (filters.incompleteOnly && !isIncompleteSeedDemandRow(row)) return false;
  if (filters.suppliers.length === 0 && !filters.withoutSupplier) return true;
  const supplier = getEffectiveSupplier(row);
  return supplier ? filters.suppliers.some((item) => item.id === supplier.id) : filters.withoutSupplier;
}

/** Searched: the visible crop label, and the crop's own name and species names as synonyms. */
export const matchSeedDemandSearch = (
  row: SeedDemand,
  speciesNames: readonly string[],
  terms: readonly string[],
): SynonymMatch => (
  matchTermsWithSynonyms([formatCropDisplayName(row)], [row.crop_name, ...speciesNames], terms)
);

/** Rows without an effective supplier come last in both directions; ties go by crop and variety. */
export function sortSeedDemandRows(
  rows: readonly SeedDemand[],
  sort: SeedDemandSort,
  locale: string,
): SeedDemand[] {
  const collator = new Intl.Collator(locale, { numeric: true });
  const sign = sort.direction === 'asc' ? 1 : -1;
  const byCrop = (a: SeedDemand, b: SeedDemand): number => (
    collator.compare(getCropDisplayName(a), getCropDisplayName(b))
    || collator.compare(getCropVariety(a), getCropVariety(b))
  );
  if (sort.column === 'crop') {
    return [...rows].sort((a, b) => sign * byCrop(a, b));
  }
  return [...rows].sort((a, b) => {
    const left = getEffectiveSupplier(a)?.name;
    const right = getEffectiveSupplier(b)?.name;
    if (!left || !right) return Number(!left) - Number(!right) || byCrop(a, b);
    return sign * collator.compare(left, right) || byCrop(a, b);
  });
}

/** The suppliers effective in the rows, plus selected ones so they can be deselected. */
export function getSeedDemandSupplierOptions(
  rows: readonly SeedDemand[],
  selected: readonly SeedDemandSupplierRef[],
  locale: string,
): SeedDemandSupplierRef[] {
  const names = new Map(selected.map(({ id, name }) => [id, name]));
  rows.forEach((row) => {
    const supplier = getEffectiveSupplier(row);
    if (supplier) names.set(supplier.id, supplier.name);
  });
  const collator = new Intl.Collator(locale, { numeric: true });
  return Array.from(names, ([id, name]) => ({ id, name })).sort((a, b) => collator.compare(a.name, b.name));
}

/** The rows with the given ids, in that order; ids without a row are dropped. */
export function pickSeedDemandRows(rows: readonly SeedDemand[], cropIds: readonly number[]): SeedDemand[] {
  const byId = new Map(rows.map((row) => [row.crop_id, row]));
  return cropIds.flatMap((id) => byId.get(id) ?? []);
}
