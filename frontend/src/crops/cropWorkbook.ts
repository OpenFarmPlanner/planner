import type { Crop } from '../api/types';
import { sheetFromRecords, type TabularCell, type TabularColumn, type TabularSheet, type TabularSheetCell } from '../export/tabularSheet';
import {
  binary, call, cell, column, concat, internalLinkPrefix, num, text, type FormulaExpr, type TabularFormula,
} from '../export/workbookFormula';
import {
  CATALOGUE_IDENTITY_KEY, CHOICE_SEPARATOR, CROP_REF_KEY, OFFER_COLUMNS, OFFER_REF_KEY, PACKAGE_COLUMNS,
  PACKAGE_UNIT_OPTIONS, PLANT_HEALTH_COLUMNS, PLANT_HEALTH_NAME_KEY, SEED_EXEMPTION_OPTIONS, SEED_STATUS_OPTIONS,
  exchangeHeader, exchangeInfoSheet, exchangeSheetNames, offerRecords, offerRows, packageRows, plantHealthRecords,
  plantHealthRows, tabularColumns, type ExchangeSheetNames, type OfferRecord, type PlantHealthRecord,
} from './cropExchangeColumns';
import { PLANT_HEALTH_NAMES_KEY, PLANT_HEALTH_STATE_KEY } from './plantHealthExchange';
import { PLANT_HEALTH_STATE_LABELS } from './spreadsheetColumns';

/**
 * The ODS/XLSX form of the portable crop export (#2001): the #2000 tables plus
 * navigation links, readable lookups, dropdowns, grouped key columns and an
 * editing help sheet. Everything added here is generated and workbook-only;
 * the import reads the same keys as from CSV and ignores the added columns.
 * See docs/crop-spreadsheet-import.md#workbook-navigation-2001.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

/** Header keys of the workbook-only columns; the import skips them. */
export const WORKBOOK_COLUMN_KEYS = {
  cropChoice: 'crop_choice', offerLinks: 'offer_links', offerChoice: 'offer_choice',
  cultureLink: 'culture_link', packageLinks: 'package_links', offerLink: 'offer_link', guide: 'guide',
  plantHealthLinks: 'plant_health_links',
} as const;
export const WORKBOOK_ONLY_KEYS: ReadonlySet<string> = new Set(Object.values(WORKBOOK_COLUMN_KEYS));

const choice = (...parts: string[]): string => parts.join(CHOICE_SEPARATOR);
const cropLabel = (crop: Crop): string => (crop.variety ? `${crop.name} – ${crop.variety}` : crop.name);

/** Culture columns: the key, its selection label, then name and variety of the culture sheet. */
const CUL = { key: 0, choice: 1, name: 2, variety: 3, links: 4 } as const;

const OFFER_KEYS = [
  OFFER_REF_KEY, WORKBOOK_COLUMN_KEYS.offerChoice, CROP_REF_KEY, 'crop_name', 'variety', WORKBOOK_COLUMN_KEYS.cultureLink,
  'supplier_name', WORKBOOK_COLUMN_KEYS.packageLinks,
  ...OFFER_COLUMNS.map(col => col.key).filter(key => ![OFFER_REF_KEY, CROP_REF_KEY, 'crop_name', 'variety', 'supplier_name'].includes(key)),
];
const PACKAGE_KEYS = [
  OFFER_REF_KEY, 'crop_name', 'variety', 'supplier_name', WORKBOOK_COLUMN_KEYS.offerLink,
  'size_value', 'size_unit', 'price', 'package_currency',
];
const PLANT_HEALTH_KEYS = [
  CROP_REF_KEY, 'crop_name', 'variety', WORKBOOK_COLUMN_KEYS.cultureLink, PLANT_HEALTH_NAME_KEY, CATALOGUE_IDENTITY_KEY,
];
const OFF = (key: string): number => OFFER_KEYS.indexOf(key);
const PKG = (key: string): number => PACKAGE_KEYS.indexOf(key);
const PH = (key: string): number => PLANT_HEALTH_KEYS.indexOf(key);

const NAV_HEADERS: Record<string, string> = {
  [WORKBOOK_COLUMN_KEYS.cropChoice]: 'export.columns.cropChoice',
  [WORKBOOK_COLUMN_KEYS.offerLinks]: 'export.columns.offerLinks',
  [WORKBOOK_COLUMN_KEYS.offerChoice]: 'export.columns.offerChoice',
  [WORKBOOK_COLUMN_KEYS.cultureLink]: 'export.columns.cultureLink',
  [WORKBOOK_COLUMN_KEYS.packageLinks]: 'export.columns.packageLinks',
  [WORKBOOK_COLUMN_KEYS.offerLink]: 'export.columns.offerLink',
  [WORKBOOK_COLUMN_KEYS.plantHealthLinks]: 'export.columns.plantHealthLinks',
};

/** The exchange columns in workbook order; added and lookup columns hold formulas. */
function workbookColumns(keys: string[], base: typeof OFFER_COLUMNS, formulaKeys: string[], t: T): TabularColumn<string>[] {
  const baseColumns = new Map(tabularColumns(base, t).map(col => [col.key, col]));
  return keys.map(key => {
    const known = baseColumns.get(key);
    const header = known?.header ?? exchangeHeader(t, NAV_HEADERS[key], key);
    if (formulaKeys.includes(key) || !known) return { key, header, type: 'formula' };
    return known;
  });
}

/** The key a reference cell names: the text before " · ", or the whole cell. */
const keyOf = (col: number): FormulaExpr => call('IFERROR',
  call('LEFT', cell(col), binary('-', call('FIND', text(CHOICE_SEPARATOR), cell(col)), num(1))), cell(col));

/** The value of `valueCol` in the row of `sheet` whose `keyCol` is `key`, as text. */
const lookup = (sheet: string, valueCol: number, key: FormulaExpr, keyCol: number): FormulaExpr => call('IFERROR',
  concat(call('INDEX', column(sheet, valueCol), call('MATCH', key, column(sheet, keyCol), num(0))), text('')), text(''));

/** References to `key` in a column, as bare keys or as choice labels. */
const countRefs = (sheet: string, col: number, key: FormulaExpr): FormulaExpr => binary('+',
  call('COUNTIF', column(sheet, col), key), call('COUNTIF', column(sheet, col), concat(key, text(`${CHOICE_SEPARATOR}*`))));
const firstRef = (sheet: string, col: number, key: FormulaExpr): FormulaExpr => call('IFERROR',
  call('MATCH', concat(key, text(`${CHOICE_SEPARATOR}*`)), column(sheet, col), num(0)), call('MATCH', key, column(sheet, col), num(0)));

const hyperlink = (sheet: string, targetCol: number, row: FormulaExpr, label: FormulaExpr): FormulaExpr => (
  call('HYPERLINK', concat(text(internalLinkPrefix(sheet, targetCol)), row), label)
);

/** "Offers ({{number}}) →" with a calculated number, and its export-time value. */
function countLabel(t: T, labelKey: string, count: FormulaExpr): FormulaExpr {
  const [before, after = ''] = t(labelKey, { number: '\u0000' }).split('\u0000');
  return concat(text(before), count, text(after));
}

/** A link to the first related row, or a "none" text; empty without a key. */
function relatedLinks(
  t: T, keyCol: number, target: { sheet: string; col: number; linkCol: number }, labels: [string, string], count: number,
): TabularFormula {
  const key = cell(keyCol);
  const counted = countRefs(target.sheet, target.col, key);
  const formula = call('IF', binary('=', key, text('')), text(''), call('IF', binary('=', counted, num(0)), text(t(labels[1])),
    hyperlink(target.sheet, target.linkCol, firstRef(target.sheet, target.col, key), countLabel(t, labels[0], counted))));
  return count > 0
    ? { formula, value: t(labels[0], { number: count }), link: true }
    : { formula, value: t(labels[1]) };
}

const backLink = (t: T, sheet: string, targetCol: number, key: FormulaExpr, keyCol: number, labelKey: string): TabularFormula => ({
  formula: call('IFERROR', hyperlink(sheet, targetCol, call('MATCH', key, column(sheet, keyCol), num(0)), text(t(labelKey))), text('')),
  value: t(labelKey),
  link: true,
});

const lookupCell = (formula: FormulaExpr, value: string | null | undefined): TabularFormula => ({ formula, value: value ?? '' });

/**
 * Positions in a culture row: `rest` is the part after the variety, and the
 * pest and disease link follows the entries' source column at `plantHealthAt`.
 */
interface CultureLayout { plantHealthAt: number }

function* cultureRowsWithNavigation(
  rows: Iterable<readonly TabularCell[]>, crops: readonly Crop[], refs: readonly string[],
  records: OfferRecord[], healthRecords: PlantHealthRecord[], names: ExchangeSheetNames, layout: CultureLayout, t: T,
): Generator<TabularSheetCell[]> {
  const offerCounts = new Map<string, number>();
  for (const record of records) offerCounts.set(record.cropRef, (offerCounts.get(record.cropRef) ?? 0) + 1);
  const healthCounts = new Map<string, number>();
  for (const record of healthRecords) healthCounts.set(record.cropRef, (healthCounts.get(record.cropRef) ?? 0) + 1);
  const split = (rest: TabularSheetCell[], link: TabularSheetCell): TabularSheetCell[] => (layout.plantHealthAt < 0
    ? rest : [...rest.slice(0, layout.plantHealthAt + 1), link, ...rest.slice(layout.plantHealthAt + 1)]);
  let index = -1;
  for (const [ref, ...cells] of rows) {
    const [name, variety, ...rest] = cells;
    if (index === -1) {
      yield [ref, exchangeHeader(t, NAV_HEADERS.crop_choice, WORKBOOK_COLUMN_KEYS.cropChoice), name, variety,
        exchangeHeader(t, NAV_HEADERS.offer_links, WORKBOOK_COLUMN_KEYS.offerLinks),
        ...split(rest, exchangeHeader(t, NAV_HEADERS.plant_health_links, WORKBOOK_COLUMN_KEYS.plantHealthLinks))];
    } else {
      const label: TabularFormula = {
        formula: call('IF', binary('=', cell(CUL.key), text('')), text(''), concat(cell(CUL.key), text(CHOICE_SEPARATOR),
          cell(CUL.name), call('IF', binary('=', cell(CUL.variety), text('')), text(''), concat(text(' – '), cell(CUL.variety))))),
        value: choice(refs[index], cropLabel(crops[index])),
      };
      const links = relatedLinks(t, CUL.key, { sheet: names.offers, col: OFF(CROP_REF_KEY), linkCol: OFF(CROP_REF_KEY) },
        ['export.links.offers', 'export.links.noOffers'], offerCounts.get(refs[index]) ?? 0);
      const healthLinks = relatedLinks(t, CUL.key,
        { sheet: names.plantHealth, col: PH(CROP_REF_KEY), linkCol: PH(PLANT_HEALTH_NAME_KEY) },
        ['export.links.plantHealth', 'export.links.noPlantHealth'], healthCounts.get(refs[index]) ?? 0);
      yield [ref, label, name, variety, links, ...split(rest, healthLinks)];
    }
    index++;
  }
}

function* workbookOfferRows(records: OfferRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  const cropKey = keyOf(OFF(CROP_REF_KEY));
  const rows = offerRows(records, t);
  for (const record of records) {
    const row = rows.next().value as Record<string, TabularSheetCell>;
    yield {
      ...row,
      [WORKBOOK_COLUMN_KEYS.offerChoice]: {
        formula: call('IF', binary('=', cell(OFF(OFFER_REF_KEY)), text('')), text(''), concat(cell(OFF(OFFER_REF_KEY)),
          text(CHOICE_SEPARATOR), cell(OFF('crop_name')), call('IF', binary('=', cell(OFF('variety')), text('')), text(''),
            concat(text(' – '), cell(OFF('variety')))), text(CHOICE_SEPARATOR), cell(OFF('supplier_name')))),
        value: choice(record.ref, cropLabel(record.crop), record.offer.supplier_name),
      },
      [CROP_REF_KEY]: choice(record.cropRef, cropLabel(record.crop)),
      crop_name: lookupCell(lookup(names.cultures, CUL.name, cropKey, CUL.key), record.crop.name),
      variety: lookupCell(lookup(names.cultures, CUL.variety, cropKey, CUL.key), record.crop.variety),
      [WORKBOOK_COLUMN_KEYS.cultureLink]: backLink(t, names.cultures, CUL.name, cropKey, CUL.key, 'export.links.crop'),
      [WORKBOOK_COLUMN_KEYS.packageLinks]: relatedLinks(t, OFF(OFFER_REF_KEY),
        { sheet: names.packages, col: PKG(OFFER_REF_KEY), linkCol: PKG(OFFER_REF_KEY) },
        ['export.links.packages', 'export.links.noPackages'], record.offer.packages.length),
    };
  }
}

function* workbookPackageRows(records: OfferRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  const offerKey = keyOf(PKG(OFFER_REF_KEY));
  const fromOffer = (key: string, value: string | null | undefined) => lookupCell(
    lookup(names.offers, OFF(key), offerKey, OFF(OFFER_REF_KEY)), value,
  );
  const rows = packageRows(records, t);
  for (const record of records) {
    for (let index = 0; index < record.offer.packages.length; index++) {
      const row = rows.next().value as Record<string, TabularSheetCell>;
      yield {
        ...row,
        [OFFER_REF_KEY]: choice(record.ref, cropLabel(record.crop), record.offer.supplier_name),
        crop_name: fromOffer('crop_name', record.crop.name),
        variety: fromOffer('variety', record.crop.variety),
        supplier_name: fromOffer('supplier_name', record.offer.supplier_name),
        package_currency: fromOffer('package_currency', record.offer.package_currency),
        [WORKBOOK_COLUMN_KEYS.offerLink]: backLink(t, names.offers, OFF('supplier_name'), offerKey, OFF(OFFER_REF_KEY), 'export.links.offer'),
      };
    }
  }
}

function* workbookPlantHealthRows(records: PlantHealthRecord[], names: ExchangeSheetNames, t: T): Generator<Record<string, TabularSheetCell>> {
  const cropKey = keyOf(PH(CROP_REF_KEY));
  const rows = plantHealthRows(records);
  for (const record of records) {
    const row = rows.next().value as Record<string, TabularSheetCell>;
    yield {
      ...row,
      [CROP_REF_KEY]: choice(record.cropRef, cropLabel(record.crop)),
      crop_name: lookupCell(lookup(names.cultures, CUL.name, cropKey, CUL.key), record.crop.name),
      variety: lookupCell(lookup(names.cultures, CUL.variety, cropKey, CUL.key), record.crop.variety),
      [WORKBOOK_COLUMN_KEYS.cultureLink]: backLink(t, names.cultures, CUL.name, cropKey, CUL.key, 'export.links.crop'),
    };
  }
}

const enumLabels = (options: Record<string, string>, t: T): string[] => Object.values(options).map(key => t(key));

function guideSheet(names: ExchangeSheetNames, crops: number, offers: number, t: T): TabularSheet {
  const values = {
    crops: names.cultures, offers: names.offers, packages: names.packages, supplier: t('form.supplier'),
    cropKey: `C${crops + 1}`, offerKey: `O${offers + 1}`, plantHealth: names.plantHealth,
    names: t('plantHealth.spreadsheet.names'), source: t('plantHealth.spreadsheet.state'),
    ...Object.fromEntries(Object.entries(PLANT_HEALTH_STATE_LABELS).map(([state, label]) => [state, t(label)])),
  };
  const lines = ['links', 'keys', 'addCrop', 'addOffer', 'addPackage', 'sorting', 'selection',
    'plantHealthNames', 'plantHealthSource', 'plantHealthReferences']
    .map(line => ({ [WORKBOOK_COLUMN_KEYS.guide]: t(`export.guide.${line}`, values) }));
  return sheetFromRecords(names.guide, [{
    key: WORKBOOK_COLUMN_KEYS.guide, header: exchangeHeader(t, 'export.tables.guide', WORKBOOK_COLUMN_KEYS.guide), type: 'string',
  }], lines, { header: true });
}

/** Cultures, supplier offers, package sizes, pest and disease entries, editing help and file info of an ODS or XLSX export. */
export function workbookSheets(
  crops: readonly Crop[], refs: readonly string[], cultureRows: Iterable<readonly TabularCell[]>, t: T, exportedAt: Date,
  /** The column keys of `cultureRows`, the key first. */
  cultureKeys: readonly string[],
): TabularSheet[] {
  const names = exchangeSheetNames(t);
  const records = offerRecords(crops, refs);
  const healthRecords = plantHealthRecords(crops, refs);
  // `rest` starts after key, name and variety; the workbook adds the label and offer links before it.
  const stateIndex = cultureKeys.indexOf(PLANT_HEALTH_STATE_KEY);
  const plantHealthAt = stateIndex < 0 || !cultureKeys.includes(PLANT_HEALTH_NAMES_KEY) ? -1 : stateIndex - 3;
  const cultureValidations = plantHealthAt < 0 ? [] : [{
    column: CUL.links + 1 + plantHealthAt, source: { values: enumLabels(PLANT_HEALTH_STATE_LABELS, t) },
  }];
  const healthColumns = workbookColumns(PLANT_HEALTH_KEYS, PLANT_HEALTH_COLUMNS, ['crop_name', 'variety'], t);
  const healthValidations = crops.length ? [{
    column: PH(CROP_REF_KEY), source: { sheet: names.cultures, column: CUL.choice, firstRow: 2, lastRow: crops.length + 1 },
    prompt: t('export.prompts.chooseCrop', { key: `C${crops.length + 1}` }),
  }] : [];
  const offerColumns = workbookColumns(OFFER_KEYS, OFFER_COLUMNS, ['crop_name', 'variety'], t);
  const packageColumns = workbookColumns(PACKAGE_KEYS, PACKAGE_COLUMNS, ['crop_name', 'variety', 'supplier_name', 'package_currency'], t);
  const offerValidations = [
    ...(crops.length ? [{
      column: OFF(CROP_REF_KEY), source: { sheet: names.cultures, column: CUL.choice, firstRow: 2, lastRow: crops.length + 1 },
      prompt: t('export.prompts.chooseCrop', { key: `C${crops.length + 1}` }),
    }] : []),
    { column: OFF('seed_status'), source: { values: enumLabels(SEED_STATUS_OPTIONS, t) } },
    { column: OFF('seed_exemption_status'), source: { values: enumLabels(SEED_EXEMPTION_OPTIONS, t) } },
  ];
  const packageValidations = [
    ...(records.length ? [{
      column: PKG(OFFER_REF_KEY), source: { sheet: names.offers, column: OFF(WORKBOOK_COLUMN_KEYS.offerChoice), firstRow: 2, lastRow: records.length + 1 },
      prompt: t('export.prompts.chooseOffer', { key: `O${records.length + 1}` }),
    }] : []),
    { column: PKG('size_unit'), source: { values: enumLabels(PACKAGE_UNIT_OPTIONS, t) } },
  ];
  return [
    {
      name: names.cultures,
      rows: cultureRowsWithNavigation(cultureRows, crops, refs, records, healthRecords, names, { plantHealthAt }, t),
      layout: { header: true, hiddenColumns: [CUL.key, CUL.choice], validations: cultureValidations },
    },
    sheetFromRecords(names.offers, offerColumns, workbookOfferRows(records, names, t), {
      header: true, hiddenColumns: [OFF(OFFER_REF_KEY), OFF(WORKBOOK_COLUMN_KEYS.offerChoice)], validations: offerValidations,
    }),
    sheetFromRecords(names.packages, packageColumns, workbookPackageRows(records, names, t), {
      header: true, validations: packageValidations,
    }),
    sheetFromRecords(names.plantHealth, healthColumns, workbookPlantHealthRows(healthRecords, names, t), {
      header: true, hiddenColumns: [PH(CATALOGUE_IDENTITY_KEY)], validations: healthValidations,
    }),
    guideSheet(names, crops.length, records.length, t),
    exchangeInfoSheet(names, t, exportedAt, { header: true }),
  ];
}
