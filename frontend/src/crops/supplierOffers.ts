import type { Crop, CropSupplierData } from '../api/types';
import { selectedSupplierName } from './supplierDataRows';

/** A package size of a portable offer; prices are decimal strings in the offer currency. */
export interface PortablePackage {
  size_value: number;
  size_unit: 'g' | 'seeds';
  price: string | null;
}

/**
 * One supplier offer of a crop in a portable crop file (#2000). Field names
 * follow the offer API, except `legacy_price`, the offer-level amount without
 * package and currency, and the supplier's own name and homepage.
 */
export interface PortableOffer {
  supplier_name: string;
  supplier_homepage_url: string;
  supplier_product_name: string;
  supplier_product_url: string;
  supplier_url: string;
  source_url: string;
  seed_status: NonNullable<CropSupplierData['seed_status']>;
  seed_exemption_status: NonNullable<CropSupplierData['seed_exemption_status']>;
  germination_rate: number | null;
  package_currency: string;
  legacy_price: string | null;
  notes: string;
  packages: PortablePackage[];
}

/** The fields shared by the offers worksheet and the nested JSON offer, in column order. */
export const PORTABLE_OFFER_VALUE_KEYS = [
  'supplier_name', 'supplier_homepage_url', 'supplier_product_name', 'supplier_product_url',
  'supplier_url', 'source_url', 'seed_status', 'seed_exemption_status', 'germination_rate',
  'package_currency', 'legacy_price', 'notes',
] as const satisfies readonly (keyof PortableOffer)[];

/** The homepage the inline supplier creation stores when none is known. */
const PLACEHOLDER_HOMEPAGE = 'https://example.invalid';

const decimalText = (value: unknown): string | null => {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
};

const toPortablePackages = (offer: CropSupplierData): PortablePackage[] => (
  (offer.packaging_sizes ?? []).flatMap((size) => {
    if (!size || (size.size_unit !== 'g' && size.size_unit !== 'seeds')) return [];
    const value = Number(size.size_value);
    if (!Number.isFinite(value) || value <= 0) return [];
    return [{ size_value: value, size_unit: size.size_unit, price: decimalText(size.price) }];
  })
);

export const toPortableOffers = (crop: Crop): PortableOffer[] => (
  (crop.supplier_data ?? []).flatMap((offer) => {
    const supplierName = offer.supplier?.name || offer.supplier_name || '';
    if (!supplierName.trim()) return [];
    const homepage = offer.supplier?.homepage_url ?? '';
    return [{
      supplier_name: supplierName,
      supplier_homepage_url: homepage === PLACEHOLDER_HOMEPAGE ? '' : homepage,
      supplier_product_name: offer.supplier_product_name ?? '',
      supplier_product_url: offer.supplier_product_url ?? '',
      supplier_url: offer.supplier_url ?? '',
      source_url: offer.source_url ?? '',
      seed_status: offer.seed_status ?? 'unknown',
      seed_exemption_status: offer.seed_exemption_status ?? 'unknown',
      germination_rate: offer.germination_rate ?? null,
      package_currency: offer.package_currency ?? '',
      legacy_price: decimalText(offer.price),
      notes: offer.notes ?? '',
      packages: toPortablePackages(offer),
    }];
  })
);

/** The saved seed-demand selection by supplier name, or an explicit null. */
export const portableSelectedSupplier = (crop: Crop): string | null => selectedSupplierName(crop) || null;
