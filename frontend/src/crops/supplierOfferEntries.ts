import { useCallback, useMemo, useState } from 'react';
import type { CropSupplierData } from '../api/types';
import { createTransientId } from '../utils/transientId';
import { hasSelectedSupplier, hasSupplierInformation } from './supplierDataRows';

/** Display state of one supplier entry in the offer editor, parallel to its draft row. */
export interface SupplierOfferEntry {
  key: string;
  expanded: boolean;
  /** Added in this editing session: it has no saved data and can be discarded locally. */
  added: boolean;
}

export interface SupplierEntryIssues {
  missingSupplier: boolean;
  currencyRequired: boolean;
}

const createEntry = (expanded: boolean, added: boolean): SupplierOfferEntry => ({
  key: createTransientId('supplier-entry'),
  expanded,
  added,
});

// The requested (first) entry starts open; any further draft rows start collapsed.
const initialEntries = (rowCount: number): SupplierOfferEntry[] => (
  Array.from({ length: rowCount }, (_value, index) => createEntry(index === 0, false))
);

export interface SupplierOfferEntries {
  entries: SupplierOfferEntry[];
  reset: (rowCount: number) => void;
  setExpanded: (index: number, expanded: boolean) => void;
  /** Appends an open entry for a new draft row and collapses the others. */
  add: () => void;
  remove: (index: number) => void;
  /** Opens the entries that need attention; the first one receives focus. */
  reveal: (indexes: number[]) => void;
  /** Bumped by `reveal`, with the entry that should receive focus. */
  revealRequest: { count: number; key: string | null };
}

const matchRowCount = (entries: SupplierOfferEntry[], rowCount: number): SupplierOfferEntry[] => (
  entries.length === rowCount ? entries : [
    ...entries.slice(0, rowCount),
    ...Array.from({ length: Math.max(0, rowCount - entries.length) }, () => createEntry(true, false)),
  ]
);

/**
 * Keeps one display entry per supplier draft row. Rows only change through the
 * editor, which updates both together; a length mismatch is padded or trimmed.
 */
export function useSupplierOfferEntries(rowCount: number): SupplierOfferEntries {
  const [stored, setStored] = useState(() => initialEntries(rowCount));
  const [revealRequest, setRevealRequest] = useState<{ count: number; key: string | null }>({ count: 0, key: null });
  const entries = useMemo(() => matchRowCount(stored, rowCount), [rowCount, stored]);
  const update = useCallback((change: (current: SupplierOfferEntry[]) => SupplierOfferEntry[]) => {
    setStored((previous) => change(matchRowCount(previous, rowCount)));
  }, [rowCount]);

  const reset = useCallback((count: number) => setStored(initialEntries(count)), []);
  const setExpanded = useCallback((index: number, expanded: boolean) => update((current) => (
    current.map((entry, entryIndex) => (entryIndex === index ? { ...entry, expanded } : entry))
  )), [update]);
  const add = useCallback(() => update((current) => [
    ...current.map((entry) => ({ ...entry, expanded: false })),
    createEntry(true, true),
  ]), [update]);
  const remove = useCallback((index: number) => update((current) => (
    current.filter((_entry, entryIndex) => entryIndex !== index)
  )), [update]);
  const reveal = useCallback((indexes: number[]) => {
    if (indexes.length === 0) return;
    update((current) => current.map((entry, index) => (indexes.includes(index) ? { ...entry, expanded: true } : entry)));
    setRevealRequest((previous) => ({ count: previous.count + 1, key: entries[Math.min(...indexes)]?.key ?? null }));
  }, [entries, update]);

  return { entries, reset, setExpanded, add, remove, reveal, revealRequest };
}

export function getSupplierEntryIssues(row: CropSupplierData): SupplierEntryIssues {
  return {
    missingSupplier: !hasSelectedSupplier(row) && hasSupplierInformation(row),
    currencyRequired: !row.package_currency && Boolean(row.packaging_sizes?.some((pkg) => pkg.price != null)),
  };
}

export const hasSupplierEntryIssue = (issues: SupplierEntryIssues): boolean => (
  issues.missingSupplier || issues.currencyRequired
);

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
const hasNumber = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

// Offer fields a validation response can name, and whether a draft row holds a value for them.
const OFFER_FIELD_HAS_VALUE: Record<string, (row: CropSupplierData) => boolean> = {
  supplier_product_name: (row) => hasText(row.supplier_product_name),
  supplier_product_url: (row) => hasText(row.supplier_product_url),
  source_url: (row) => hasText(row.source_url),
  notes: (row) => hasText(row.notes),
  germination_rate: (row) => hasNumber(row.germination_rate),
  price: (row) => hasNumber(row.price),
  package_currency: (row) => hasText(row.package_currency),
  packaging_sizes: (row) => Boolean(row.packaging_sizes?.length),
};

/**
 * Draft rows a rejected save concerns. The response names the offer field but
 * not the row, so every row holding a value for that field is opened, or all
 * rows when none does.
 */
export function supplierEntryIndexesForSaveError(error: unknown, rows: CropSupplierData[]): number[] {
  const response = (error as { response?: { status?: number; data?: unknown } } | null)?.response;
  if (response?.status !== 400) return [];
  const fields = response.data && typeof response.data === 'object' ? Object.keys(response.data) : [];
  const matches = rows.flatMap((row, index) => (
    fields.some((field) => OFFER_FIELD_HAS_VALUE[field]?.(row)) ? [index] : []
  ));
  return matches.length > 0 ? matches : rows.map((_row, index) => index);
}
