import type { Crop, CropGrowingMethod, PlantHealthSelection } from '../api/types';
import {
  distinctHeadings, sheetFromRecords, tabularSheetNames, type TabularCell, type TabularColumn, type TabularLayout, type TabularSheet,
} from '../export/tabularSheet';
import { formatIsoDate } from '../utils/isoDate';
import { PORTABLE_OFFER_VALUE_KEYS, toPortableOffers, type PortableOffer } from './supplierOffers';
import { exportedPlantHealth } from './plantHealthExchange';
import { formatTimingWindows, TIMING_WINDOW_KINDS, windowsOfKind } from './timingWindows';
import { cropFileLabel } from './cropFileLabels';

/**
 * The tables of the portable crop export (#2000, #2135): one row per culture,
 * per crop-specific supplier record ("supplier data") and per package size.
 * Related rows name their crop, variety and supplier in readable columns;
 * export-local keys (C1, O1, never database IDs) sit in hidden columns and,
 * with every heading and choice label, in the manifest. Headings are plain
 * localized labels. See docs/crop-spreadsheet-import.md.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export const CROP_EXCHANGE_FORMAT = 'openfarmplanner.crops';
/**
 * Version of the spreadsheet layout: 2 linked rows by bracketed keys only
 * (#2000), 3 by readable crop, variety and supplier columns plus a manifest
 * (#2135). The JSON format keeps its own `CROP_EXPORT_SCHEMA_VERSION`.
 */
export const CROP_SPREADSHEET_SCHEMA_VERSION = 3;
export const CROP_REF_KEY = 'crop_ref';
export const OFFER_REF_KEY = 'offer_ref';
export const PLANT_HEALTH_NAME_KEY = 'plant_health_name';
export const CATALOGUE_IDENTITY_KEY = 'catalogue_identity';
export const GROWING_METHOD_NAME_KEY = 'growing_method_name';

/** Canonical table keys of the manifest; `supplier_offers` is the internal name of the supplier data. */
export type ExchangeTableKey = 'cultures' | 'supplier_offers' | 'package_sizes' | 'plant_health' | 'growing_methods';

export interface ExchangeColumn {
  key: string;
  headerKey: string;
  type: 'id' | 'string' | 'number' | 'enum';
  /** An export-local key: grouped and collapsed in a workbook. */
  hidden?: boolean;
  /** Code → label key, for `enum` columns. */
  options?: Record<string, string>;
}

const status = (prefix: string, codes: readonly string[]) => (
  Object.fromEntries(codes.map(code => [code, `${prefix}.${code}`]))
);

export const SEED_STATUS_OPTIONS = status('form.seedStatusOptions', ['organic', 'in_conversion', 'conventional', 'unknown']);
export const SEED_EXEMPTION_OPTIONS = status('form.seedExemptionStatusOptions', ['approved', 'not_approved', 'not_required', 'unknown']);
export const PACKAGE_UNIT_OPTIONS = { g: 'common:units.grams', seeds: 'form.packageUnitSeeds' };

const OFFER_VALUE_HEADERS: Record<(typeof PORTABLE_OFFER_VALUE_KEYS)[number], Omit<ExchangeColumn, 'key'>> = {
  supplier_name: { headerKey: 'export.columns.supplier', type: 'string' },
  supplier_homepage_url: { headerKey: 'export.columns.supplierHomepage', type: 'string' },
  supplier_product_name: { headerKey: 'form.supplierProductNameLabel', type: 'string' },
  supplier_product_url: { headerKey: 'form.supplierProductUrl', type: 'string' },
  supplier_url: { headerKey: 'export.columns.offerSupplierUrl', type: 'string' },
  source_url: { headerKey: 'form.supplierSourceUrl', type: 'string' },
  seed_status: { headerKey: 'form.seedStatus', type: 'enum', options: SEED_STATUS_OPTIONS },
  seed_exemption_status: { headerKey: 'form.seedExemptionStatus', type: 'enum', options: SEED_EXEMPTION_OPTIONS },
  germination_rate: { headerKey: 'form.germinationRate', type: 'number' },
  package_currency: { headerKey: 'export.columns.currency', type: 'string' },
  notes: { headerKey: 'form.notes', type: 'string' },
};

/** The readable crop of a related row; the import finds the culture by them (#2135). */
const CROP_COLUMNS: ExchangeColumn[] = [
  { key: 'crop_name', headerKey: 'export.columns.crop', type: 'string' },
  { key: 'variety', headerKey: 'form.variety', type: 'string' },
];
const CROP_KEY_COLUMN: ExchangeColumn = { key: CROP_REF_KEY, headerKey: 'export.columns.cropKey', type: 'id', hidden: true };
const OFFER_KEY_COLUMN: ExchangeColumn = { key: OFFER_REF_KEY, headerKey: 'export.columns.offerKey', type: 'id', hidden: true };

export const OFFER_COLUMNS: ExchangeColumn[] = [
  OFFER_KEY_COLUMN,
  CROP_KEY_COLUMN,
  ...CROP_COLUMNS,
  ...PORTABLE_OFFER_VALUE_KEYS.map(key => ({ key, ...OFFER_VALUE_HEADERS[key] })),
];

export const PACKAGE_COLUMNS: ExchangeColumn[] = [
  OFFER_KEY_COLUMN,
  ...CROP_COLUMNS,
  { key: 'supplier_name', headerKey: 'export.columns.supplier', type: 'string' },
  { key: 'size_value', headerKey: 'form.packageSizeLabel', type: 'number' },
  { key: 'size_unit', headerKey: 'form.packageUnitLabel', type: 'enum', options: PACKAGE_UNIT_OPTIONS },
  { key: 'price', headerKey: 'form.offerPackagePrice', type: 'number' },
  { key: 'package_currency', headerKey: 'export.columns.currency', type: 'string' },
];

/**
 * One row per effective pest and disease entry of a culture (#2065). The
 * culture's names cell decides which entries it has; these rows keep the
 * catalogue identity of each name.
 */
export const PLANT_HEALTH_COLUMNS: ExchangeColumn[] = [
  CROP_KEY_COLUMN,
  ...CROP_COLUMNS,
  { key: PLANT_HEALTH_NAME_KEY, headerKey: 'export.columns.plantHealthName', type: 'string' },
  { key: CATALOGUE_IDENTITY_KEY, headerKey: 'export.columns.catalogueIdentity', type: 'id', hidden: true },
];

export const METHOD_CULTIVATION_TYPE_OPTIONS = {
  pre_cultivation: 'form.cultivationTypePreCultivation', direct_sowing: 'form.cultivationTypeDirectSowing',
};

/**
 * One row per growing method of a Kultur or of a crop without one (#2912);
 * a linked Sorte offers its Kultur's and has no rows. Empty cells keep the
 * method's value on import; window cells use the culture sheet's text form.
 */
export const GROWING_METHOD_COLUMNS: ExchangeColumn[] = [
  CROP_KEY_COLUMN,
  ...CROP_COLUMNS,
  { key: GROWING_METHOD_NAME_KEY, headerKey: 'export.columns.growingMethod', type: 'string' },
  { key: 'cultivation_type', headerKey: 'form.cultivationType', type: 'enum', options: METHOD_CULTIVATION_TYPE_OPTIONS },
  { key: 'growth_duration_days', headerKey: 'form.growthDurationDays', type: 'number' },
  { key: 'harvest_duration_days', headerKey: 'form.harvestDurationDays', type: 'number' },
  { key: 'propagation_duration_days', headerKey: 'form.propagationDurationDays', type: 'number' },
  { key: 'row_spacing_cm', headerKey: 'form.rowSpacingCm', type: 'number' },
  { key: 'distance_within_row_cm', headerKey: 'form.distanceWithinRowCm', type: 'number' },
  ...TIMING_WINDOW_KINDS.map((kind): ExchangeColumn => ({
    key: `${kind}_windows`, headerKey: `timingWindows.kinds.${kind}`, type: 'string',
  })),
];

export const EXCHANGE_TABLE_COLUMNS: Record<Exclude<ExchangeTableKey, 'cultures'>, ExchangeColumn[]> = {
  supplier_offers: OFFER_COLUMNS, package_sizes: PACKAGE_COLUMNS, plant_health: PLANT_HEALTH_COLUMNS,
  growing_methods: GROWING_METHOD_COLUMNS,
};

/**
 * Navigation columns of an ODS/XLSX export (#2001), generated and never read.
 * `crop_choice` and `offer_choice` are the selection labels of #2001
 * workbooks, which a reimport still skips.
 */
export const WORKBOOK_COLUMN_KEYS = {
  cropChoice: 'crop_choice', offerLinks: 'offer_links', offerChoice: 'offer_choice',
  cultureLink: 'culture_link', packageLinks: 'package_links', offerLink: 'offer_link', guide: 'guide',
  plantHealthLinks: 'plant_health_links',
} as const;
export const WORKBOOK_ONLY_KEYS: ReadonlySet<string> = new Set(Object.values(WORKBOOK_COLUMN_KEYS));

/** Headings of the navigation columns current workbooks write, by key. */
export const NAVIGATION_HEADER_KEYS: Readonly<Record<string, string>> = {
  [WORKBOOK_COLUMN_KEYS.offerLinks]: 'export.columns.offerLinks',
  [WORKBOOK_COLUMN_KEYS.cultureLink]: 'export.columns.cultureLink',
  [WORKBOOK_COLUMN_KEYS.packageLinks]: 'export.columns.packageLinks',
  [WORKBOOK_COLUMN_KEYS.offerLink]: 'export.columns.offerLink',
  [WORKBOOK_COLUMN_KEYS.plantHealthLinks]: 'export.columns.plantHealthLinks',
};

/** The stable key in a header like "Label [key]" of a #2000–#2092 export, if any. */
export const headerStableKey = (header: unknown): string | null => (
  typeof header === 'string' ? /\[([a-z_]+)\]\s*$/.exec(header)?.[1] ?? null : null
);

/** Separates the key from its readable label in a #2001 reference cell ("C1 · Karotte – Nantaise"). */
export const CHOICE_SEPARATOR = ' · ';

/**
 * The export-local key a #2001 reference cell names: the whole text when that
 * is a known key, otherwise the part before the first separator of a choice label.
 */
export const referenceKey = (text: string, isKnown: (key: string) => boolean): string => {
  if (isKnown(text)) return text;
  const index = text.indexOf(CHOICE_SEPARATOR);
  return index > 0 ? text.slice(0, index).trim() : text;
};

export const cropRefs = (crops: readonly Crop[]): string[] => crops.map((_crop, index) => `C${index + 1}`);

export const decimalCell = (value: string | number | null): number | null => {
  if (value === null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** The sheet columns with their localized, per-sheet distinct headings. */
export const tabularColumns = (columns: readonly ExchangeColumn[], t: T): TabularColumn<string>[] => {
  const headings = distinctHeadings(columns.map(column => cropFileLabel(t, column.headerKey)));
  return columns.map((column, index) => ({
    key: column.key, header: headings[index], type: column.type === 'enum' ? 'string' : column.type,
  }));
};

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

const cropCells = (crop: Crop) => ({ crop_name: crop.name, variety: crop.variety || null });

export function* offerRows(records: OfferRecord[], t: T): Generator<Partial<Record<string, TabularCell>>> {
  for (const { ref, cropRef, crop, offer } of records) {
    yield {
      offer_ref: ref, crop_ref: cropRef, ...cropCells(crop),
      ...Object.fromEntries(PORTABLE_OFFER_VALUE_KEYS.map(key => [key, offer[key] === '' ? null : offer[key]])),
      seed_status: t(SEED_STATUS_OPTIONS[offer.seed_status]),
      seed_exemption_status: t(SEED_EXEMPTION_OPTIONS[offer.seed_exemption_status]),
    };
  }
}

export function* packageRows(records: OfferRecord[], t: T): Generator<Partial<Record<string, TabularCell>>> {
  for (const { ref, crop, offer } of records) {
    for (const size of offer.packages) {
      yield {
        offer_ref: ref, ...cropCells(crop),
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
      crop_ref: cropRef, ...cropCells(crop),
      [PLANT_HEALTH_NAME_KEY]: entry.name, [CATALOGUE_IDENTITY_KEY]: entry.catalogue_identity ?? null,
    };
  }
}

export interface GrowingMethodRecord { cropRef: string; crop: Crop; method: CropGrowingMethod }

/** The own methods of every culture, in culture order. */
export const growingMethodRecords = (crops: readonly Crop[], refs: readonly string[]): GrowingMethodRecord[] => (
  crops.flatMap((crop, index) => (crop.growing_methods ?? []).map(method => ({ cropRef: refs[index], crop, method })))
);

export function* growingMethodRows(
  records: readonly GrowingMethodRecord[], t: T,
): Generator<Partial<Record<string, TabularCell>>> {
  for (const { cropRef, crop, method } of records) {
    yield {
      crop_ref: cropRef, ...cropCells(crop),
      [GROWING_METHOD_NAME_KEY]: method.name,
      cultivation_type: t(METHOD_CULTIVATION_TYPE_OPTIONS[method.cultivation_type]),
      growth_duration_days: method.growth_duration_days,
      harvest_duration_days: method.harvest_duration_days,
      propagation_duration_days: method.propagation_duration_days,
      row_spacing_cm: method.row_spacing_cm,
      distance_within_row_cm: method.distance_within_row_cm,
      ...Object.fromEntries(TIMING_WINDOW_KINDS.map(kind => [
        `${kind}_windows`, formatTimingWindows(windowsOfKind(method.timing_windows, kind), t) || null,
      ])),
    };
  }
}

export interface ExchangeSheetNames {
  cultures: string; offers: string; packages: string; info: string; guide: string; plantHealth: string;
  growingMethods: string;
}

/** Final worksheet names (CSV file names), unique and within the workbook limits. */
export const exchangeSheetNames = (t: T): ExchangeSheetNames => {
  const [cultures, offers, packages, info, guide, plantHealth, growingMethods] = tabularSheetNames([
    t('title'), t('export.tables.supplierOffers'), t('export.tables.packageSizes'), t('export.tables.info'),
    t('export.tables.guide'), t('export.tables.plantHealth'), t('export.tables.growingMethods'),
  ]);
  return { cultures, offers, packages, info, guide, plantHealth, growingMethods };
};

/** The column positions of each written sheet, for the manifest. */
export interface ManifestTable {
  key: ExchangeTableKey | 'guide';
  sheet: string;
  columns: readonly { key: string; heading: string }[];
}

/** Section headings of the manifest; a reader recognises a section by its heading row in any language. */
export const MANIFEST_SECTIONS = {
  properties: ['export.columns.infoKey', 'export.columns.infoValue'],
  columns: ['export.manifest.table', 'export.manifest.sheet', 'export.manifest.position', 'export.manifest.heading', 'export.manifest.field'],
  values: ['export.manifest.table', 'export.manifest.field', 'export.manifest.code', 'export.manifest.label'],
  records: ['export.manifest.record', 'export.columns.crop', 'form.variety', 'export.columns.supplier'],
} as const;
export type ManifestSection = keyof typeof MANIFEST_SECTIONS;

export interface ManifestInput {
  tables: readonly ManifestTable[];
  /** Localized labels of coded values: `[table, field, code, label]`. */
  values: readonly (readonly [ExchangeTableKey, string, string, string])[];
  crops: readonly Crop[];
  refs: readonly string[];
  records: readonly OfferRecord[];
  template?: boolean;
}

const tableNames = (names: ExchangeSheetNames): [string, string][] => [
  ['cultures', names.cultures], ['supplier_offers', names.offers], ['package_sizes', names.packages],
  ['plant_health', names.plantHealth], ['growing_methods', names.growingMethods],
];

/** The coded values of the related tables with their labels, for the manifest. */
export const relatedTableValues = (t: T): ManifestInput['values'] => [
  ...Object.entries(SEED_STATUS_OPTIONS).map(([code, key]) => ['supplier_offers', 'seed_status', code, t(key)] as const),
  ...Object.entries(SEED_EXEMPTION_OPTIONS).map(([code, key]) => ['supplier_offers', 'seed_exemption_status', code, t(key)] as const),
  ...Object.entries(PACKAGE_UNIT_OPTIONS).map(([code, key]) => ['package_sizes', 'size_unit', code, t(key)] as const),
  ...Object.entries(METHOD_CULTIVATION_TYPE_OPTIONS)
    .map(([code, key]) => ['growing_methods', 'cultivation_type', code, t(key)] as const),
];

/**
 * The manifest (#2135): file properties, every written column with its sheet,
 * position, localized heading and canonical field key, every coded value with
 * its label, and the export-time crop, variety and supplier of each
 * export-local key. A hidden sheet in workbooks, a CSV file in the archive.
 * Sections follow each other without blank rows, which readers drop and which
 * would shift the row numbers of import messages.
 */
export const exchangeManifestSheet = (
  names: ExchangeSheetNames, input: ManifestInput, t: T, exportedAt: Date, layout?: TabularLayout,
): TabularSheet => {
  const heading = (section: ManifestSection) => MANIFEST_SECTIONS[section].map(key => t(key));
  function* rows(): Generator<TabularCell[]> {
    yield heading('properties');
    yield ['format', CROP_EXCHANGE_FORMAT];
    yield ['schema_version', String(CROP_SPREADSHEET_SCHEMA_VERSION)];
    if (input.template) yield ['workbook_kind', 'import_template'];
    yield ['exported_at', formatIsoDate(exportedAt)];
    for (const [key, sheet] of tableNames(names)) {
      // Growing methods have a table only in files of crops with methods (#2912).
      if (key !== 'growing_methods' || input.tables.some(table => table.key === key)) yield [`table.${key}`, sheet];
    }
    yield heading('columns');
    for (const table of input.tables) {
      for (const [index, column] of table.columns.entries()) yield [table.key, table.sheet, index + 1, column.heading, column.key];
    }
    yield heading('values');
    for (const value of input.values) yield [...value];
    yield heading('records');
    for (const [index, crop] of input.crops.entries()) yield [input.refs[index], crop.name, crop.variety || null, null];
    for (const { ref, crop, offer } of input.records) yield [ref, crop.name, crop.variety || null, offer.supplier_name];
  }
  return { name: names.info, rows: rows(), layout };
};

/** Columns of a sheet built by `sheetFromRecords`, for the manifest. */
export const manifestColumns = (columns: readonly TabularColumn<string>[]): ManifestTable['columns'] => (
  columns.map(column => ({ key: column.key, heading: column.header }))
);

/** The tables of CSV, cultures first so readers of the first worksheet still find the crops. */
export function exchangeSheets(
  crops: readonly Crop[],
  refs: readonly string[],
  culture: { columns: ManifestTable['columns']; rows: Iterable<readonly TabularCell[]>; values: ManifestInput['values'] },
  t: T,
  exportedAt: Date,
  templateGuide?: { sheet: TabularSheet; table: ManifestTable },
): TabularSheet[] {
  const names = exchangeSheetNames(t);
  const records = offerRecords(crops, refs);
  const columnsFor = (columns: readonly ExchangeColumn[]) => tabularColumns(
    templateGuide ? columns.filter(column => !column.hidden) : columns, t,
  );
  const offerColumns = columnsFor(OFFER_COLUMNS);
  const packageColumns = columnsFor(PACKAGE_COLUMNS);
  const healthColumns = columnsFor(PLANT_HEALTH_COLUMNS);
  const methodColumns = columnsFor(GROWING_METHOD_COLUMNS);
  const methodRecords = templateGuide ? [] : growingMethodRecords(crops, refs);
  const methodTable: ManifestTable[] = methodRecords.length
    ? [{ key: 'growing_methods', sheet: names.growingMethods, columns: manifestColumns(methodColumns) }] : [];
  const layout = templateGuide ? { header: true } : undefined;
  return [
    { name: names.cultures, rows: culture.rows, layout },
    sheetFromRecords(names.offers, offerColumns, offerRows(records, t), layout),
    sheetFromRecords(names.packages, packageColumns, packageRows(records, t), layout),
    sheetFromRecords(names.plantHealth, healthColumns, plantHealthRows(plantHealthRecords(crops, refs)), layout),
    ...methodRecords.length
      ? [sheetFromRecords(names.growingMethods, methodColumns, growingMethodRows(methodRecords, t), layout)] : [],
    ...templateGuide ? [templateGuide.sheet] : [],
    exchangeManifestSheet(names, {
      tables: [
        { key: 'cultures', sheet: names.cultures, columns: culture.columns },
        { key: 'supplier_offers', sheet: names.offers, columns: manifestColumns(offerColumns) },
        { key: 'package_sizes', sheet: names.packages, columns: manifestColumns(packageColumns) },
        { key: 'plant_health', sheet: names.plantHealth, columns: manifestColumns(healthColumns) },
        ...methodTable,
        ...templateGuide ? [templateGuide.table] : [],
      ],
      values: [...culture.values, ...relatedTableValues(t)],
      crops: templateGuide ? [] : crops, refs, records: templateGuide ? [] : records,
      template: Boolean(templateGuide),
    }, t, exportedAt, templateGuide ? { header: true, hidden: true } : undefined),
  ];
}
