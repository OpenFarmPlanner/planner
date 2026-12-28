import { useCallback, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import type { CropSupplierData, SupplierSeedPackage } from '../api/types';
import { createTransientId } from '../utils/transientId';
import { hasSelectedSupplier, hasSupplierInformation } from './supplierDataRows';
import { getDecimalLimitViolation, type DecimalFieldLimit } from './validation';

/** Display state of one supplier entry in the offer editor, parallel to its draft row. */
export interface SupplierOfferEntry {
  key: string;
  expanded: boolean;
  /** Added in this editing session: it has no saved data and can be discarded locally. */
  added: boolean;
}

export type SupplierPackageAmountIssue = 'required' | 'positive' | 'duplicate';
export type SupplierPackagePriceIssue = 'negative' | 'max_whole_digits' | 'max_decimal_places' | 'invalid';

export interface SupplierPackageIssues {
  amount?: SupplierPackageAmountIssue;
  price?: SupplierPackagePriceIssue;
}

export interface SupplierEntryIssues {
  missingSupplier: boolean;
  duplicateSupplier: boolean;
  currencyRequired: boolean;
  germinationRateInvalid: boolean;
  packages: SupplierPackageIssues[];
}

/**
 * Matches `MAX_PACKAGE_PRICE = Decimal('99999999.9999')` and
 * `PRICE_DECIMAL_PLACES = Decimal('0.0001')` in `backend/farm/common/offer_pricing.py`.
 */
export const SUPPLIER_PACKAGE_PRICE_LIMIT: DecimalFieldLimit = {
  maxDigits: 12,
  maxDecimalPlaces: 4,
};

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

const hasText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';
const hasNumber = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

const packageKey = (pkg: SupplierSeedPackage): string | null => {
  if (pkg.size_unit !== 'g' && pkg.size_unit !== 'seeds') return null;
  if (typeof pkg.size_value !== 'number' || !Number.isFinite(pkg.size_value) || pkg.size_value <= 0) return null;
  return `${pkg.size_unit}:${pkg.size_value}`;
};

const getPackagePriceIssue = (price: unknown): SupplierPackagePriceIssue | undefined => {
  if (!hasNumber(price)) return undefined;
  const numeric = typeof price === 'number'
    ? price
    : Number(String(price).trim().replace(',', '.'));
  if (!Number.isFinite(numeric)) return 'invalid';
  if (numeric < 0) return 'negative';
  return getDecimalLimitViolation(price, SUPPLIER_PACKAGE_PRICE_LIMIT) ?? undefined;
};

const supplierIdentityKey = (row: CropSupplierData): string | null => {
  const id = row.supplier_id ?? row.supplier?.id;
  if (typeof id === 'number' && Number.isFinite(id)) return `id:${id}`;
  const name = typeof row.supplier_name_input === 'string'
    ? row.supplier_name_input.trim().toLowerCase().replace(/\s+/g, ' ')
    : '';
  return name ? `name:${name}` : null;
};

/**
 * Row indexes that repeat a supplier already used by another saved offer or
 * an earlier entry in the dialog.
 */
export function getDuplicateSupplierEntryIndexes(
  rows: readonly CropSupplierData[],
  existingRows: readonly CropSupplierData[] = [],
): Set<number> {
  const seen = new Set<string>();
  existingRows.forEach((row) => {
    const key = supplierIdentityKey(row);
    if (key) seen.add(key);
  });
  const duplicates = new Set<number>();
  rows.forEach((row, index) => {
    const key = supplierIdentityKey(row);
    if (!key) return;
    if (seen.has(key)) duplicates.add(index);
    else seen.add(key);
  });
  return duplicates;
}

export function getSupplierEntryIssues(
  row: CropSupplierData,
  duplicateSupplier = false,
): SupplierEntryIssues {
  const packages = row.packaging_sizes ?? [];
  const germinationRate = row.germination_rate;
  const germinationRateInvalid = hasNumber(germinationRate) && (
    !Number.isFinite(Number(germinationRate))
    || Number(germinationRate) < 0
    || Number(germinationRate) > 100
  );

  const keyCounts = new Map<string, number>();
  const pricedKeys = new Set<string>();
  const keys = packages.map((pkg) => {
    const key = packageKey(pkg);
    if (key) {
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
      if (hasNumber(pkg.price)) pricedKeys.add(key);
    }
    return key;
  });

  const packageIssues: SupplierPackageIssues[] = packages.map((pkg, index) => {
    let amount: SupplierPackageAmountIssue | undefined;
    if (pkg.size_value === null || pkg.size_value === undefined) {
      amount = 'required';
    } else if (typeof pkg.size_value !== 'number' || !Number.isFinite(pkg.size_value) || pkg.size_value <= 0) {
      amount = 'positive';
    } else {
      const key = keys[index];
      if (key && (keyCounts.get(key) ?? 0) > 1 && pricedKeys.has(key)) {
        amount = 'duplicate';
      }
    }
    return {
      amount,
      price: getPackagePriceIssue(pkg.price),
    };
  });

  return {
    missingSupplier: !hasSelectedSupplier(row) && hasSupplierInformation(row),
    duplicateSupplier,
    currencyRequired: !row.package_currency && packages.some((pkg) => hasNumber(pkg.price)),
    germinationRateInvalid,
    packages: packageIssues,
  };
}

export function getAllSupplierEntryIssues(
  rows: readonly CropSupplierData[],
  existingRows: readonly CropSupplierData[] = [],
): SupplierEntryIssues[] {
  const duplicates = getDuplicateSupplierEntryIndexes(rows, existingRows);
  return rows.map((row, index) => getSupplierEntryIssues(row, duplicates.has(index)));
}

/** Signals that saving would duplicate a supplier offer added elsewhere after the editor opened. */
export class DuplicateSupplierOfferError extends Error {
  readonly indexes: number[];

  constructor(indexes: number[]) {
    super('Duplicate supplier offer');
    this.name = 'DuplicateSupplierOfferError';
    this.indexes = indexes;
  }
}

export const hasSupplierEntryIssue = (
  issues: SupplierEntryIssues,
  mode: 'live' | 'submit' = 'submit',
): boolean => {
  const hasLiveIssue = issues.germinationRateInvalid || issues.packages.some((pkg) => (
    pkg.amount === 'positive' || pkg.amount === 'duplicate' || Boolean(pkg.price)
  ));
  if (mode === 'live') return hasLiveIssue;
  return hasLiveIssue
    || issues.missingSupplier
    || issues.duplicateSupplier
    || issues.currencyRequired
    || issues.packages.some((pkg) => pkg.amount === 'required');
};

export function formatPackageAmountIssue(
  issue: SupplierPackageAmountIssue | undefined,
  t: TFunction,
): string | undefined {
  if (issue === 'required' || issue === 'positive') return t('form.seedRateValueRequired');
  if (issue === 'duplicate') return t('form.offerPackageSizeDuplicate');
  return undefined;
}

export function formatPackagePriceIssue(
  issue: SupplierPackagePriceIssue | undefined,
  t: TFunction,
): string | undefined {
  if (issue === 'negative') return t('common:validation.minValue', { limit: 0 });
  if (issue === 'max_whole_digits') return t('common:validation.numberTooLarge');
  if (issue === 'max_decimal_places') {
    return t('common:validation.maxDecimalPlaces', { limit: SUPPLIER_PACKAGE_PRICE_LIMIT.maxDecimalPlaces });
  }
  if (issue === 'invalid') return t('form.offerPackagePriceInvalid');
  return undefined;
}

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
