import type { Crop, PlantHealthSelection } from '../api/types';
import {
  sheetFromRecords, tabularSheetNames, type TabularCell, type TabularColumn, type TabularLayout, type TabularSheet,
} from '../export/tabularSheet';
import { formatIsoDate } from '../utils/isoDate';
import { CROP_EXPORT_SCHEMA_VERSION } from './exportUtils';
import { PORTABLE_OFFER_VALUE_KEYS, toPortableOffers, type PortableOffer } from './supplierOffers';
import { exportedPlantHealth } from './plantHealthExchange';

/**
 * The tables of the portable crop export (#2000): one row per culture, per
 * supplier offer and per package size, linked by export-local keys. Headers
 * read "Localized label [stable_key]", so a file is recognised in every UI
 * language; the keys never are database IDs. See docs/crop-spreadsheet-import.md.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export const CROP_EXCHANGE_FORMAT = 'openfarmplanner.crops';
export const CROP_REF_KEY = 'crop_ref';
export const OFFER_REF_KEY = 'offer_ref';
export const PLANT_HEALTH_NAME_KEY = 'plant_health_name';
export const CATALOGUE_IDENTITY_KEY = 'catalogue_identity';

export type ExchangeTableKey = 'cultures' | 'supplier_offers' | 'package_sizes' | 'plant_health' | 'info';

export interface ExchangeColumn {
  key: string;
  headerKey: string;
  type: 'id' | 'string' | 'number' | 'enum';
  /** Readable context only; import identifies rows by their keys, never by these. */
  context?: boolean;
  /** Code → label key, for `enum` columns. */
  options?: Record<string, string>;
}

const status = (prefix: string, codes: readonly string[]) => (
  Object.fromEntries(codes.map(code => [code, `${prefix}.${code}`]))
);

export const SEED_STATUS_OPTIONS = status('form.seedStatusOptions', ['organic', 'in_conversion', 'conventional', 'unknown']);
export const SEED_EXEMPTION_OPTIONS = status('form.seedExemptionStatusOptions', ['approved', 'not_approved', 'not_required', 'unknown']);
export const PACKAGE_UNIT_OPTIONS = { g: 'form.packageUnitGram', seeds: 'form.packageUnitSeeds' };

const OFFER_VALUE_HEADERS: Record<(typeof PORTABLE_OFFER_VALUE_KEYS)[number], Omit<ExchangeColumn, 'key'>> = {
  supplier_name: { headerKey: 'form.supplier', type: 'string' },
  supplier_homepage_url: { headerKey: 'export.columns.supplierHomepage', type: 'string' },
  supplier_product_name: { headerKey: 'form.supplierProductNameLabel', type: 'string' },
  supplier_product_url: { headerKey: 'form.supplierProductUrl', type: 'string' },
  supplier_url: { headerKey: 'export.columns.offerSupplierUrl', type: 'string' },
  source_url: { headerKey: 'form.supplierSourceUrl', type: 'string' },
  seed_status: { headerKey: 'form.seedStatus', type: 'enum', options: SEED_STATUS_OPTIONS },
  seed_exemption_status: { headerKey: 'form.seedExemptionStatus', type: 'enum', options: SEED_EXEMPTION_OPTIONS },
  germination_rate: { headerKey: 'form.germinationRate', type: 'number' },
  package_currency: { headerKey: 'form.offerCurrency', type: 'string' },
  legacy_price: { headerKey: 'export.columns.legacyPrice', type: 'number' },
  notes: { headerKey: 'form.notes', type: 'string' },
};

const CONTEXT_COLUMNS: ExchangeColumn[] = [
  { key: 'crop_name', headerKey: 'form.name', type: 'string', context: true },
  { key: 'variety', headerKey: 'form.variety', type: 'string', context: true },
];

export const OFFER_COLUMNS: ExchangeColumn[] = [
  { key: OFFER_REF_KEY, headerKey: 'export.columns.offerKey', type: 'id' },
  { key: CROP_REF_KEY, headerKey: 'export.columns.cropKey', type: 'id' },
  ...CONTEXT_COLUMNS,
  ...PORTABLE_OFFER_VALUE_KEYS.map(key => ({ key, ...OFFER_VALUE_HEADERS[key] })),
];

export const PACKAGE_COLUMNS: ExchangeColumn[] = [
  { key: OFFER_REF_KEY, headerKey: 'export.columns.offerKey', type: 'id' },
  ...CONTEXT_COLUMNS,
  { key: 'supplier_name', headerKey: 'form.supplier', type: 'string', context: true },
  { key: 'size_value', headerKey: 'form.packageSizeLabel', type: 'number' },
  { key: 'size_unit', headerKey: 'form.packageUnitLabel', type: 'enum', options: PACKAGE_UNIT_OPTIONS },
  { key: 'price', headerKey: 'form.offerPackagePrice', type: 'number' },
  { key: 'package_currency', headerKey: 'form.offerCurrency', type: 'string', context: true },
];

/**
 * One row per effective pest and disease entry of a culture (#2065). The
 * culture's names cell decides which entries it has; these rows keep the
 * catalogue identity of each name.
 */
export const PLANT_HEALTH_COLUMNS: ExchangeColumn[] = [
  { key: CROP_REF_KEY, headerKey: 'export.columns.cropKey', type: 'id' },
  ...CONTEXT_COLUMNS,
  { key: PLANT_HEALTH_NAME_KEY, headerKey: 'export.columns.plantHealthName', type: 'string' },
  { key: CATALOGUE_IDENTITY_KEY, headerKey: 'export.columns.catalogueIdentity', type: 'id' },
];

export const INFO_COLUMNS: ExchangeColumn[] = [
  { key: 'key', headerKey: 'export.columns.infoKey', type: 'string' },
  { key: 'value', headerKey: 'export.columns.infoValue', type: 'string' },
];

export const exchangeHeader = (t: T, headerKey: string, key: string): string => `${t(headerKey)} [${key}]`;

/** Separates the key from its readable label in a workbook reference ("C1 · Karotte – Nantaise"). */
export const CHOICE_SEPARATOR = ' · ';

/**
 * The export-local key a reference cell names: the whole text when that is a
 * known key, otherwise the part before the first separator of a choice label.
 */
export const referenceKey = (text: string, isKnown: (key: string) => boolean): string => {
  if (isKnown(text)) return text;
  const index = text.indexOf(CHOICE_SEPARATOR);
  return index > 0 ? text.slice(0, index).trim() : text;
};

/** The stable key in a header like "Label [key]", if any. */
export const headerStableKey = (header: unknown): string | null => (
  typeof header === 'string' ? /\[([a-z_]+)\]\s*$/.exec(header)?.[1] ?? null : null
);

export const cropRefs = (crops: readonly Crop[]): string[] => crops.map((_crop, index) => `C${index + 1}`);

export const decimalCell = (value: string | number | null): number | null => {
  if (value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const tabularColumns = (columns: ExchangeColumn[], t: T): TabularColumn<string>[] => columns.map(column => ({
  key: column.key,
  header: exchangeHeader(t, column.headerKey, column.key),
  type: column.type === 'enum' ? 'string' : column.type,
}));

export interface OfferRecord { ref: string; cropRef: string; crop: Crop; offer: PortableOffer }

export function offerRecords(crops: readonly Crop[], refs: readonly string[]): OfferRecord[] {
  const records: OfferRecord[] = [];
  crops.forEach((crop, index) => {
    for (const offer of toPortableOffers(crop)) {
      records.push({ ref: `O${records.length + 1}`, cropRef: refs[index], crop, offer });
    }
  });
  return records;
}

export function* offerRows(records: OfferRecord[], t: T): Generator<Partial<Record<string, TabularCell>>> {
  for (const { ref, cropRef, crop, offer } of records) {
    yield {
      offer_ref: ref, crop_ref: cropRef, crop_name: crop.name, variety: crop.variety || null,
      ...Object.fromEntries(PORTABLE_OFFER_VALUE_KEYS.map(key => [key, offer[key] === '' ? null : offer[key]])),
      seed_status: t(SEED_STATUS_OPTIONS[offer.seed_status]),
      seed_exemption_status: t(SEED_EXEMPTION_OPTIONS[offer.seed_exemption_status]),
      legacy_price: decimalCell(offer.legacy_price),
    };
  }
}

export function* packageRows(records: OfferRecord[], t: T): Generator<Partial<Record<string, TabularCell>>> {
  for (const { ref, crop, offer } of records) {
    for (const size of offer.packages) {
      yield {
        offer_ref: ref, crop_name: crop.name, variety: crop.variety || null,
        supplier_name: offer.supplier_name, size_value: size.size_value,
        size_unit: t(PACKAGE_UNIT_OPTIONS[size.size_unit]), price: decimalCell(size.price),
        package_currency: offer.package_currency || null,
      };
    }
  }
}

export interface PlantHealthRecord { cropRef: string; crop: Crop; entry: PlantHealthSelection }

/** The effective entries of every culture, inherited ones included, in culture order. */
export const plantHealthRecords = (crops: readonly Crop[], refs: readonly string[]): PlantHealthRecord[] => (
  crops.flatMap((crop, index) => (exportedPlantHealth(crop)?.entries ?? [])
    .map(entry => ({ cropRef: refs[index], crop, entry })))
);

export function* plantHealthRows(records: readonly PlantHealthRecord[]): Generator<Partial<Record<string, TabularCell>>> {
  for (const { cropRef, crop, entry } of records) {
    yield {
      crop_ref: cropRef, crop_name: crop.name, variety: crop.variety || null,
      [PLANT_HEALTH_NAME_KEY]: entry.name, [CATALOGUE_IDENTITY_KEY]: entry.catalogue_identity ?? null,
    };
  }
}

export interface ExchangeSheetNames {
  cultures: string; offers: string; packages: string; info: string; guide: string; plantHealth: string;
}

/** Final worksheet names (CSV file names), unique and within the workbook limits. */
export const exchangeSheetNames = (t: T): ExchangeSheetNames => {
  const [cultures, offers, packages, info, guide, plantHealth] = tabularSheetNames([
    t('title'), t('export.tables.supplierOffers'), t('export.tables.packageSizes'), t('export.tables.info'),
    t('export.tables.guide'), t('export.tables.plantHealth'),
  ]);
  return { cultures, offers, packages, info, guide, plantHealth };
};

export const exchangeInfoSheet = (names: ExchangeSheetNames, t: T, exportedAt: Date, layout?: TabularLayout): TabularSheet => {
  const infoRows: Record<string, TabularCell>[] = [
    { key: 'format', value: CROP_EXCHANGE_FORMAT },
    { key: 'schema_version', value: String(CROP_EXPORT_SCHEMA_VERSION) },
    { key: 'exported_at', value: formatIsoDate(exportedAt) },
    { key: 'table.cultures', value: names.cultures },
    { key: 'table.supplier_offers', value: names.offers },
    { key: 'table.package_sizes', value: names.packages },
    { key: 'table.plant_health', value: names.plantHealth },
  ];
  return sheetFromRecords(names.info, tabularColumns(INFO_COLUMNS, t), infoRows, layout);
};

/** The tables of CSV, cultures first so readers of the first worksheet still find the crops. */
export function exchangeSheets(
  crops: readonly Crop[],
  refs: readonly string[],
  cultureRows: Iterable<readonly TabularCell[]>,
  t: T,
  exportedAt: Date,
): TabularSheet[] {
  const names = exchangeSheetNames(t);
  const records = offerRecords(crops, refs);
  return [
    { name: names.cultures, rows: cultureRows },
    sheetFromRecords(names.offers, tabularColumns(OFFER_COLUMNS, t), offerRows(records, t)),
    sheetFromRecords(names.packages, tabularColumns(PACKAGE_COLUMNS, t), packageRows(records, t)),
    sheetFromRecords(names.plantHealth, tabularColumns(PLANT_HEALTH_COLUMNS, t), plantHealthRows(plantHealthRecords(crops, refs))),
    exchangeInfoSheet(names, t, exportedAt),
  ];
}
