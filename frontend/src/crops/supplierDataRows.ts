import type { Crop, CropSupplierData, CropSupplierDataInput } from '../api/types';

type SupplierDataDraft = CropSupplierData | CropSupplierDataInput;

const hasTextValue = (value: unknown): boolean => (
  typeof value === 'string' && value.trim() !== ''
);

export function hasSelectedSupplier(row: SupplierDataDraft): boolean {
  return (
    typeof row.supplier_id === 'number' ||
    typeof (row as CropSupplierData).supplier?.id === 'number' ||
    hasTextValue(row.supplier_name_input)
  );
}

export function hasSupplierInformation(row: SupplierDataDraft): boolean {
  return (
    hasTextValue(row.supplier_product_name) ||
    hasTextValue(row.supplier_product_url) ||
    hasTextValue(row.supplier_url) ||
    hasTextValue(row.notes) ||
    hasTextValue(row.source_url) ||
    (row.germination_rate !== null && row.germination_rate !== undefined) ||
    (row.price !== null && row.price !== undefined) ||
    Boolean(row.packaging_sizes?.length) ||
    (row.seed_status !== undefined && row.seed_status !== 'unknown') ||
    (row.seed_exemption_status !== undefined && row.seed_exemption_status !== 'unknown')
  );
}

export function isEmptySupplierDataRow(row: SupplierDataDraft): boolean {
  return !hasSelectedSupplier(row) && !hasSupplierInformation(row);
}

export function hasSupplierDataRowMissingSupplier(rows: SupplierDataDraft[] | undefined): boolean {
  return (rows ?? []).some((row) => !hasSelectedSupplier(row) && hasSupplierInformation(row));
}

export const offerSupplierId = (row: CropSupplierData): number | undefined => (
  row.supplier?.id ?? row.supplier_id ?? undefined
);

/**
 * Name of the crop's seed-demand selection, its single authoritative supplier
 * choice (#1999). The retired legacy `crop.supplier` is never used as a fallback.
 */
export function selectedSupplierName(crop: Crop): string {
  const selectedId = crop.selected_seed_demand_supplier;
  if (typeof selectedId !== 'number') return '';
  const offer = crop.supplier_data?.find((row) => offerSupplierId(row) === selectedId);
  if (offer) return offer.supplier?.name || offer.supplier_name || '';
  return crop.supplier?.id === selectedId ? crop.supplier.name : '';
}

const PACKAGE_UNIT_ORDER: Record<string, number> = { seeds: 0, g: 1 };

type OfferPackage = NonNullable<CropSupplierData['packaging_sizes']>[number];

/** Seeds before grams, each ascending by size; only for display, the stored order stays. */
export function sortPackagesForDisplay(packages: readonly OfferPackage[]): OfferPackage[] {
  const rank = (pkg: OfferPackage) => PACKAGE_UNIT_ORDER[pkg.size_unit ?? ''] ?? Object.keys(PACKAGE_UNIT_ORDER).length;
  return [...packages].sort((a, b) => rank(a) - rank(b) || (a.size_value ?? 0) - (b.size_value ?? 0));
}
