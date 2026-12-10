import { SPECIFIC_PROPERTY_PREFIX, specificPropertyDefinitions } from './specificProperties';
import type { Crop } from '../api/types';
import { buildAllCropsFilename, toPortableCrop, slugifyFilenamePart } from './exportUtils';
import { selectedSupplierName } from './supplierDataRows';
import { buildProjectDownloadFilename, downloadFilenameWord } from '../utils/downloadFilename';
import { formatCompanionCell, type CompanionItemsByKind } from './companions';
import { getLocalizedCropColumns, LIST_CELL_SEPARATOR } from './spreadsheetColumns';
import { formatTimingWindows, windowsOfKind } from './timingWindows';
import type { TimingWindowKind } from '../api/types';
import { downloadTabularFile } from '../export/tabularFile';
import type { SpreadsheetFormat } from './spreadsheetTypes';
import { CROP_REF_KEY, cropRefs as buildCropRefs, exchangeSheetNames, exchangeSheets, type ExchangeTableKey } from './cropExchangeColumns';
import { distinctHeadings, type TabularCell, type TabularSheet } from '../export/tabularSheet';
import { cropEditingGuide, workbookSheets } from './cropWorkbook';
import { exportedPlantHealth, formatPlantHealthNames } from './plantHealthExchange';

export type SpreadsheetExportFormat = SpreadsheetFormat;

type SheetT = (key: string, options?: Record<string, unknown>) => string;

/** The canonical text of the crop's own windows of the column's kind (`<kind>_windows`). */
const formatWindowCell = (crop: Crop, columnKey: string, t: SheetT): string | null => {
  const kind = columnKey.replace(/_windows$/, '') as TimingWindowKind;
  const text = formatTimingWindows(windowsOfKind(crop.timing_windows, kind), t);
  return text || null;
};

/**
 * The culture columns. In the multi-table export (#2000, `portable`) the
 * names-only supplier column is left out, because the supplier data table lists
 * every supplier.
 */
const cultureColumns = (crops: readonly Crop[], t: SheetT, portable: boolean, includeExportOnly = true) => {
  const relevantProperties = new Set(crops.flatMap((crop) => Object.keys(specificPropertyDefinitions(crop.specific_property_profile))));
  return getLocalizedCropColumns(t).filter((column) => !column.importOnly
    && (includeExportOnly || !column.exportOnly)
    && (!column.key.startsWith(SPECIFIC_PROPERTY_PREFIX) || relevantProperties.has(column.key.slice(SPECIFIC_PROPERTY_PREFIX.length)))
    && !(portable && column.key === 'supplier_names'));
};

/**
 * The key and distinct heading of each column of the multi-table export's
 * cultures table, the export-local key first; the Supplier column reads as
 * the seed-demand selection there.
 */
const portableCultureColumns = (
  crops: readonly Crop[],
  t: SheetT,
  includeExportOnly = true,
): { key: string; heading: string }[] => {
  const columns = [
    { key: CROP_REF_KEY, header: t('export.columns.cropKey') },
    ...cultureColumns(crops, t, true, includeExportOnly).map(column => ({
      key: column.key, header: column.portableHeaderKey ? t(column.portableHeaderKey) : column.header,
    })),
  ];
  const headings = distinctHeadings(columns.map(column => column.header));
  return columns.map((column, index) => ({ key: column.key, heading: headings[index] }));
};

/** The localized labels of the cultures table's coded values, for the manifest. */
const cultureValueLabels = (crops: readonly Crop[], t: SheetT, includeExportOnly = true): [ExchangeTableKey, string, string, string][] => (
  cultureColumns(crops, t, true, includeExportOnly).flatMap(column => Object.entries(column.enumExport ?? {})
    .map(([code, label]): [ExchangeTableKey, string, string, string] => ['cultures', column.key, code, label]))
);

/** The culture rows. With `cropRefs` (the multi-table export) each row starts with its export-local key. */
function* cropSheetRows(
  crops: Crop[],
  t: SheetT,
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
  companionNoteLanguage = 'de',
  cropRefs?: readonly string[],
  includeExportOnly = true,
): Generator<(string | number | null)[]> {
  const cropColumns = cultureColumns(crops, t, Boolean(cropRefs), includeExportOnly);
  yield cropRefs
    ? portableCultureColumns(crops, t, includeExportOnly).map(column => column.heading)
    : cropColumns.map(col => col.header);
  for (const [index, crop] of crops.entries()) {
    const portableCrop = toPortableCrop(crop, crop.id === undefined ? undefined : companionsByCrop?.get(crop.id));
    // The JSON format names the supplier `supplierName`; the sheet column is `supplier_name`.
    const portable: Record<string, unknown> = { ...portableCrop, supplier_name: portableCrop.supplierName };
    const cells = cropColumns.map((col) => {
      if (col.type === 'plantHealthNames') {
        return formatPlantHealthNames(exportedPlantHealth(crop)?.entries.map(entry => entry.name) ?? []);
      }
      if (col.type === 'plantHealthState') {
        const state = exportedPlantHealth(crop)?.state;
        return state ? col.enumExport?.[state] ?? state : null;
      }
      if (col.type === 'timingWindows') return formatWindowCell(crop, col.key, t);
      if (col.type === 'range' && col.rangeFields) {
        const [lowerField, upperField] = col.rangeFields;
        const lower = portable[lowerField] as number | null | undefined;
        const upper = portable[upperField] as number | null | undefined;
        // Keep incomplete ranges in their individual columns.
        if (lower == null || upper == null) return null;
        return col.key === 'sowing_depth' && lower === upper ? lower : `${lower}–${upper}`;
      }
      if (['cold', 'frost', 'light', 'dark'].some((kind) => col.key === `germination_${kind}`)) {
        const kind = col.key.replace('germination_', '') as NonNullable<Crop['germination_types']>[number];
        return crop.germination_types?.includes(kind) ? t('detail.boolean.yes') : null;
      }
      const propertyKey = col.key.startsWith(SPECIFIC_PROPERTY_PREFIX) ? col.key.slice(SPECIFIC_PROPERTY_PREFIX.length) : null;
      if (propertyKey && !specificPropertyDefinitions(crop.specific_property_profile)[propertyKey]) return null;
      const raw = propertyKey ? crop.specific_properties?.[propertyKey] : portable[col.key];
      if (raw === undefined || raw === null) return null;
      if (col.type === 'jsonList') return JSON.stringify(raw);
      if (col.type === 'companions') return formatCompanionCell(raw as CompanionItemsByKind['good'], companionNoteLanguage);
      if (Array.isArray(raw)) {
        return raw.length > 0 ? raw.map((item) => col.enumExport?.[item] ?? String(item)).join(LIST_CELL_SEPARATOR) : null;
      }
      if (col.enumExport && typeof raw === 'string') return col.enumExport[raw] ?? raw;
      if (typeof raw === 'number') return raw;
      if (typeof raw === 'boolean') return raw ? t('detail.boolean.yes') : t('detail.boolean.no');
      return String(raw);
    });
    yield cropRefs ? [cropRefs[index], ...cells] : cells;
  }
}

// The editable import-template examples and existing round-trip callers use a matrix.
export const buildSheetData = (...args: Parameters<typeof cropSheetRows>) => Array.from(cropSheetRows(...args));

/** The editable workbook uses the portable schema and readable references without export-local keys. */
export const buildEditableCropWorkbook = (
  crops: Crop[], t: SheetT, exampleCells: readonly Readonly<Record<string, TabularCell>>[],
): TabularSheet[] => {
  const refs = buildCropRefs(crops);
  const columns = portableCultureColumns(crops, t, false).slice(1);
  const [, ...samples] = buildSheetData(crops, t, undefined, undefined, refs, false);
  const rows = [columns.map(column => column.heading), ...samples.map((row, index) => (
    columns.map((column, columnIndex) => exampleCells[index]?.[column.key] ?? row[columnIndex + 1])
  ))];
  const culture = { columns, rows, values: cultureValueLabels(crops, t, false) };
  return exchangeSheets(crops, refs, culture, t, new Date(), cropEditingGuide(exchangeSheetNames(t), t, true));
};

/**
 * Cultures, supplier data, package sizes, pest and disease entries and the
 * manifest of the portable export. A `workbook` (ODS, XLSX) adds navigation,
 * dropdowns and editing help, and hides the export-local keys and the manifest.
 */
export const buildCropExchangeSheets = (
  crops: Crop[],
  t: SheetT,
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
  companionNoteLanguage = 'de',
  exportedAt = new Date(),
  workbook = false,
): TabularSheet[] => {
  const refs = buildCropRefs(crops);
  const culture = {
    columns: portableCultureColumns(crops, t),
    rows: cropSheetRows(crops, t, companionsByCrop, companionNoteLanguage, refs),
    values: cultureValueLabels(crops, t),
  };
  return workbook ? workbookSheets(crops, refs, culture, t, exportedAt) : exchangeSheets(crops, refs, culture, t, exportedAt);
};

/** ODS and XLSX write one workbook, CSV one ZIP archive of the same tables. */
export const exportCropsToSpreadsheet = (
  crops: Crop[],
  format: SpreadsheetExportFormat,
  filename: string,
  t: SheetT,
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
  companionNoteLanguage = 'de',
): void => {
  const sheets = buildCropExchangeSheets(crops, t, companionsByCrop, companionNoteLanguage, new Date(), format !== 'csv');
  downloadTabularFile(sheets, format === 'csv' ? 'zip' : format, filename);
};

export const buildSpreadsheetFilename = (
  format: SpreadsheetExportFormat,
  scope: 'single' | 'all',
  t: (key: string) => string,
  projectName: string | undefined,
  crop?: Crop,
  date = new Date(),
): string => {
  const extension = format === 'csv' ? 'zip' : format;
  if (scope === 'single' && crop) {
    const unknown = downloadFilenameWord(t, 'unknown');
    const name = slugifyFilenamePart(crop.name ?? '', unknown);
    const supplier = slugifyFilenamePart(selectedSupplierName(crop) || crop.seed_supplier || '', unknown);
    const variety = slugifyFilenamePart(crop.variety ?? '', unknown);
    return buildProjectDownloadFilename(t, t('common:downloadFilenames.crop'), extension, {
      projectName, parts: [name, supplier, variety], date,
    });
  }
  return buildAllCropsFilename(t, projectName, date, extension);
};
