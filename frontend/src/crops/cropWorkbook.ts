import type { Crop } from '../api/types';
import {
  distinctHeadings, sheetFromRecords, type TabularCell, type TabularColumn, type TabularSheet, type TabularSheetCell,
} from '../export/tabularSheet';
import {
  binary, call, cell, column, concat, internalLinkPrefix, num, text, type FormulaExpr, type TabularFormula,
} from '../export/workbookFormula';
import {
  CROP_REF_KEY, GROWING_METHOD_COLUMNS, METHOD_CULTIVATION_TYPE_OPTIONS, NAVIGATION_HEADER_KEYS, OFFER_COLUMNS,
  OFFER_REF_KEY, PACKAGE_COLUMNS, PACKAGE_UNIT_OPTIONS,
  PLANT_HEALTH_COLUMNS, PLANT_HEALTH_NAME_KEY, SEED_EXEMPTION_OPTIONS, SEED_STATUS_OPTIONS, WORKBOOK_COLUMN_KEYS,
  exchangeManifestSheet, exchangeSheetNames, manifestColumns, offerRecords, offerRows, packageRows, plantHealthRecords,
  plantHealthRows, relatedTableValues, tabularColumns, growingMethodRecords, growingMethodRows,
  type ExchangeColumn, type ExchangeSheetNames, type GrowingMethodRecord, type ManifestInput,
  type ManifestTable, type OfferRecord, type PlantHealthRecord,
} from './cropExchangeColumns';
import { PLANT_HEALTH_NAMES_KEY, PLANT_HEALTH_STATE_KEY } from './plantHealthExchange';
import { PLANT_HEALTH_STATE_LABELS } from './spreadsheetColumns';

/**
 * The ODS/XLSX form of the portable crop export (#2001, #2135): the CSV tables
 * plus navigation links, dropdowns for fixed values, collapsed key columns, an
 * editing help sheet and the manifest as a hidden sheet. Everything added
 * here is generated and workbook-only; the import reads the same columns as
 * from CSV. See docs/crop-spreadsheet-import.md#workbook-navigation-2001.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export { WORKBOOK_COLUMN_KEYS, WORKBOOK_ONLY_KEYS } from './cropExchangeColumns';

/** Culture columns: the hidden key, name and variety, then the links to the supplier data. */
const CUL = { key: 0, name: 1, variety: 2, links: 3 } as const;

const OFFER_KEYS = [
  OFFER_REF_KEY, CROP_REF_KEY, 'crop_name', 'variety', WORKBOOK_COLUMN_KEYS.cultureLink,
  'supplier_name', WORKBOOK_COLUMN_KEYS.packageLinks,
  ...OFFER_COLUMNS.map(col => col.key).filter(key => ![OFFER_REF_KEY, CROP_REF_KEY, 'crop_name', 'variety', 'supplier_name'].includes(key)),
];
const PACKAGE_KEYS = [
  OFFER_REF_KEY, 'crop_name', 'variety', 'supplier_name', WORKBOOK_COLUMN_KEYS.offerLink,
  'size_value', 'size_unit', 'price', 'package_currency',
];
const PLANT_HEALTH_KEYS = [
  CROP_REF_KEY, 'crop_name', 'variety', WORKBOOK_COLUMN_KEYS.cultureLink, PLANT_HEALTH_NAME_KEY, 'catalogue_identity',
];
const METHOD_KEYS = [
  CROP_REF_KEY, 'crop_name', 'variety', WORKBOOK_COLUMN_KEYS.cultureLink,
  ...GROWING_METHOD_COLUMNS.map(col => col.key).filter(key => ![CROP_REF_KEY, 'crop_name', 'variety'].includes(key)),
];
const METHOD = (key: string): number => METHOD_KEYS.indexOf(key);
const OFF = (key: string): number => OFFER_KEYS.indexOf(key);
const PKG = (key: string): number => PACKAGE_KEYS.indexOf(key);
const PH = (key: string): number => PLANT_HEALTH_KEYS.indexOf(key);

const navigationColumn = (key: string): ExchangeColumn => ({ key, headerKey: NAVIGATION_HEADER_KEYS[key], type: 'string' });

/** The exchange columns in workbook order with distinct headings; navigation columns hold formulas. */
function workbookColumns(keys: string[], base: readonly ExchangeColumn[], t: T): TabularColumn<string>[] {
  const byKey = new Map(base.map(col => [col.key, col]));
  const columns = tabularColumns(keys.map(key => byKey.get(key) ?? navigationColumn(key)), t);
  return columns.map(col => (byKey.has(col.key) ? col : { ...col, type: 'formula' }));
}

const hiddenIndexes = (keys: readonly string[], base: readonly ExchangeColumn[]): number[] => (
  keys.flatMap((key, index) => (base.find(col => col.key === key)?.hidden ? [index] : []))
);

const hyperlink = (sheet: string, targetCol: number, row: FormulaExpr, label: FormulaExpr): FormulaExpr => (
  call('HYPERLINK', concat(text(internalLinkPrefix(sheet, targetCol)), row), label)
);

/** "Suppliers ({{number}}) →" with a calculated number. */
function countLabel(t: T, labelKey: string, count: FormulaExpr): FormulaExpr {
  const [before, after = ''] = t(labelKey, { number: '\u0000' }).split('\u0000');
  return concat(text(before), count, text(after));
}

/** A link to the first related row by key, or a "none" text; empty without a key. */
function relatedLinks(
  t: T, keyCol: number, target: { sheet: string; col: number; linkCol: number }, labels: [string, string], count: number,
): TabularFormula {
  const key = cell(keyCol);
  const counted = call('COUNTIF', column(target.sheet, target.col), key);
  const first = call('MATCH', key, column(target.sheet, target.col), num(0));
  const formula = call('IF', binary('=', key, text('')), text(''), call('IF', binary('=', counted, num(0)), text(t(labels[1])),
    hyperlink(target.sheet, target.linkCol, first, countLabel(t, labels[0], counted))));
  return count > 0
    ? { formula, value: t(labels[0], { number: count }), link: true }
    : { formula, value: t(labels[1]) };
}

const backLink = (t: T, sheet: string, targetCol: number, keyCol: number, sourceKeyCol: number, labelKey: string): TabularFormula => ({
  formula: call('IFERROR', hyperlink(sheet, targetCol, call('MATCH', cell(sourceKeyCol), column(sheet, keyCol), num(0)), text(t(labelKey))), text('')),
  value: t(labelKey),
  link: true,
});

/** Where the pest and disease link follows the entries' source column in a culture row, or -1. */
interface CultureLayout { plantHealthAt: number }

function* cultureRowsWithNavigation(
  rows: Iterable<readonly TabularCell[]>, refs: readonly string[], headings: readonly string[],
  records: OfferRecord[], healthRecords: PlantHealthRecord[], names: ExchangeSheetNames, layout: CultureLayout, t: T,
): Generator<TabularSheetCell[]> {
  const offerCounts = new Map<string, number>();
  for (const record of records) offerCounts.set(record.cropRef, (offerCounts.get(record.cropRef) ?? 0) + 1);
  const healthCounts = new Map<string, number>();
  for (const record of healthRecords) healthCounts.set(record.cropRef, (healthCounts.get(record.cropRef) ?? 0) + 1);
  const withHealth = (cells: readonly TabularSheetCell[], link: TabularSheetCell): TabularSheetCell[] => (layout.plantHealthAt < 0
    ? [...cells] : [...cells.slice(0, layout.plantHealthAt + 1), link, ...cells.slice(layout.plantHealthAt + 1)]);
  let index = -1;
  for (const [ref, name, variety, ...rest] of rows) {
    if (index === -1) {
      yield [...headings];
    } else {
      const links = relatedLinks(t, CUL.key, { sheet: names.offers, col: OFF(CROP_REF_KEY), linkCol: OFF('crop_name') },
        ['export.links.offers', 'export.links.noOffers'], offerCounts.get(refs[index]) ?? 0);
      const healthLinks = relatedLinks(t, CUL.key,
        { sheet: names.plantHealth, col: PH(CROP_REF_KEY), linkCol: PH(PLANT_HEALTH_NAME_KEY) },
        ['export.links.plantHealth', 'export.links.noPlantHealth'], healthCounts.get(refs[index]) ?? 0);
      yield [ref, name, variety, links, ...withHealth(rest, healthLinks)];
    }
    index++;
  }
}

function* workbookOfferRows(records: OfferRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  const rows = offerRows(records, t);
  for (const record of records) {
    yield {
      ...rows.next().value as Record<string, TabularSheetCell>,
      [WORKBOOK_COLUMN_KEYS.cultureLink]: backLink(t, names.cultures, CUL.name, CUL.key, OFF(CROP_REF_KEY), 'export.links.crop'),
      [WORKBOOK_COLUMN_KEYS.packageLinks]: relatedLinks(t, OFF(OFFER_REF_KEY),
        { sheet: names.packages, col: PKG(OFFER_REF_KEY), linkCol: PKG('size_value') },
        ['export.links.packages', 'export.links.noPackages'], record.offer.packages.length),
    };
  }
}

function* workbookPackageRows(records: OfferRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  for (const row of packageRows(records, t)) {
    yield {
      ...row,
      [WORKBOOK_COLUMN_KEYS.offerLink]: backLink(t, names.offers, OFF('supplier_name'), OFF(OFFER_REF_KEY), PKG(OFFER_REF_KEY), 'export.links.offer'),
    };
  }
}

function* workbookPlantHealthRows(records: PlantHealthRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  for (const row of plantHealthRows(records)) {
    yield { ...row, [WORKBOOK_COLUMN_KEYS.cultureLink]: backLink(t, names.cultures, CUL.name, CUL.key, PH(CROP_REF_KEY), 'export.links.crop') };
  }
}

function* workbookGrowingMethodRows(
  records: GrowingMethodRecord[], names: ExchangeSheetNames, t: T,
): Generator<Record<string, TabularSheetCell>> {
  for (const row of growingMethodRows(records, t)) {
    yield {
      ...row as Record<string, TabularSheetCell>,
      [WORKBOOK_COLUMN_KEYS.cultureLink]: backLink(t, names.cultures, CUL.name, CUL.key, METHOD(CROP_REF_KEY), 'export.links.crop'),
    };
  }
}

const enumLabels = (options: Record<string, string>, t: T): string[] => Object.values(options).map(key => t(key));

const GUIDE_LINES = [
  'links', 'addCrop', 'addOffer', 'addPackage', 'rename', 'keys', 'sorting', 'selection',
  'plantHealthNames', 'plantHealthSource', 'plantHealthReferences',
];

export const cropTemplateSupplierExample = (t: T) => t('import.template.supplierExample', {
  offers: t('export.tables.supplierOffers'), packages: t('export.tables.packageSizes'),
  name: t('import.template.directSownName'), sampleVariety: t('import.template.varietyName'),
  sampleSupplier: t('import.template.supplierName'), unit: t('form.packageUnitSeeds'),
});

export function cropEditingGuide(names: ExchangeSheetNames, t: T, template = false): { sheet: TabularSheet; table: ManifestTable } {
  const values = {
    crops: names.cultures, offers: names.offers, packages: names.packages, info: names.info,
    crop: t('export.columns.crop'), variety: t('form.variety'), supplier: t('export.columns.supplier'),
    selection: t('history.fieldLabels.selectedSeedDemandSupplier'), plantHealth: names.plantHealth,
    names: t('plantHealth.spreadsheet.names'), source: t('plantHealth.spreadsheet.state'),
    ...Object.fromEntries(Object.entries(PLANT_HEALTH_STATE_LABELS).map(([state, label]) => [state, t(label)])),
  };
  const instructions = template ? [
    t('import.help.templateSamples'),
    t('import.template.optionalSheets', values),
    t('import.template.references'),
    cropTemplateSupplierExample(t),
    t('import.template.selection', { column: values.selection }),
    ...['plantHealthNames', 'plantHealthSource'].map(line => t(`export.guide.${line}`, values)),
    t('import.template.plantHealth', values),
  ] : GUIDE_LINES.map(line => t(`export.guide.${line}`, values));
  const lines = instructions.map(line => ({ [WORKBOOK_COLUMN_KEYS.guide]: line }));
  const columns = [{ key: WORKBOOK_COLUMN_KEYS.guide, header: t('export.tables.guide'), type: 'string' as const }];
  return {
    sheet: sheetFromRecords(names.guide, columns, lines, { header: true }),
    table: { key: 'guide', sheet: names.guide, columns: manifestColumns(columns) },
  };
}

/** Cultures, supplier data, package sizes, pest and disease entries, editing help and manifest of an ODS or XLSX export. */
export function workbookSheets(
  crops: readonly Crop[], refs: readonly string[],
  culture: { columns: ManifestTable['columns']; rows: Iterable<readonly TabularCell[]>; values: ManifestInput['values'] },
  t: T, exportedAt: Date,
): TabularSheet[] {
  const names = exchangeSheetNames(t);
  const records = offerRecords(crops, refs);
  const healthRecords = plantHealthRecords(crops, refs);
  // The workbook adds the supplier links after the variety and the pest and disease links after their source.
  const cultureKeys = culture.columns.map(col => col.key);
  const stateIndex = cultureKeys.indexOf(PLANT_HEALTH_STATE_KEY);
  const plantHealthAt = stateIndex < 0 || !cultureKeys.includes(PLANT_HEALTH_NAMES_KEY) ? -1 : stateIndex - (CUL.variety + 1);
  const navigation = (key: string) => ({ key, heading: t(NAVIGATION_HEADER_KEYS[key]) });
  const ordered = [
    ...culture.columns.slice(0, CUL.links), navigation(WORKBOOK_COLUMN_KEYS.offerLinks),
    ...culture.columns.slice(CUL.links, stateIndex + 1),
    ...(plantHealthAt < 0 ? [] : [navigation(WORKBOOK_COLUMN_KEYS.plantHealthLinks)]),
    ...culture.columns.slice(Math.max(stateIndex + 1, CUL.links)),
  ];
  const headings = distinctHeadings(ordered.map(col => col.heading));
  const cultureColumns = ordered.map((col, index) => ({ key: col.key, heading: headings[index] }));
  const cultureValidations = plantHealthAt < 0 ? [] : [{
    column: CUL.links + 1 + plantHealthAt, source: { values: enumLabels(PLANT_HEALTH_STATE_LABELS, t) },
  }];
  const offerColumns = workbookColumns(OFFER_KEYS, OFFER_COLUMNS, t);
  const packageColumns = workbookColumns(PACKAGE_KEYS, PACKAGE_COLUMNS, t);
  const healthColumns = workbookColumns(PLANT_HEALTH_KEYS, PLANT_HEALTH_COLUMNS, t);
  const methodColumns = workbookColumns(METHOD_KEYS, GROWING_METHOD_COLUMNS, t);
  const methodRecords = growingMethodRecords(crops, refs);
  const guide = cropEditingGuide(names, t);
  return [
    {
      name: names.cultures,
      rows: cultureRowsWithNavigation(culture.rows, refs, cultureColumns.map(col => col.heading), records, healthRecords,
        names, { plantHealthAt }, t),
      layout: { header: true, hiddenColumns: [CUL.key], validations: cultureValidations },
    },
    sheetFromRecords(names.offers, offerColumns, workbookOfferRows(records, names, t), {
      header: true, hiddenColumns: hiddenIndexes(OFFER_KEYS, OFFER_COLUMNS), validations: [
        { column: OFF('seed_status'), source: { values: enumLabels(SEED_STATUS_OPTIONS, t) } },
        { column: OFF('seed_exemption_status'), source: { values: enumLabels(SEED_EXEMPTION_OPTIONS, t) } },
      ],
    }),
    sheetFromRecords(names.packages, packageColumns, workbookPackageRows(records, names, t), {
      header: true, hiddenColumns: hiddenIndexes(PACKAGE_KEYS, PACKAGE_COLUMNS),
      validations: [{ column: PKG('size_unit'), source: { values: enumLabels(PACKAGE_UNIT_OPTIONS, t) } }],
    }),
    sheetFromRecords(names.plantHealth, healthColumns, workbookPlantHealthRows(healthRecords, names, t), {
      header: true, hiddenColumns: hiddenIndexes(PLANT_HEALTH_KEYS, PLANT_HEALTH_COLUMNS),
    }),
    // Only files of crops with growing methods get their sheet (#2912).
    ...methodRecords.length ? [sheetFromRecords(names.growingMethods, methodColumns,
      workbookGrowingMethodRows(methodRecords, names, t), {
        header: true, hiddenColumns: hiddenIndexes(METHOD_KEYS, GROWING_METHOD_COLUMNS),
        validations: [{ column: METHOD('cultivation_type'), source: { values: enumLabels(METHOD_CULTIVATION_TYPE_OPTIONS, t) } }],
      })] : [],
    guide.sheet,
    exchangeManifestSheet(names, {
      tables: [
        { key: 'cultures', sheet: names.cultures, columns: cultureColumns },
        { key: 'supplier_offers', sheet: names.offers, columns: manifestColumns(offerColumns) },
        { key: 'package_sizes', sheet: names.packages, columns: manifestColumns(packageColumns) },
        { key: 'plant_health', sheet: names.plantHealth, columns: manifestColumns(healthColumns) },
        ...methodRecords.length
          ? [{ key: 'growing_methods' as const, sheet: names.growingMethods, columns: manifestColumns(methodColumns) }] : [],
        guide.table,
      ],
      values: [...culture.values, ...relatedTableValues(t)],
      crops, refs, records,
    }, t, exportedAt, { header: true, hidden: true }),
  ];
}
