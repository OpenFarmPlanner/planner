import { SPECIFIC_PROPERTY_PREFIX, specificPropertyDefinitions } from './specificProperties';
import type { Crop } from '../api/types';
import { toPortableCrop, slugifyFilenamePart } from './exportUtils';
import { selectedSupplierName } from './supplierDataRows';
import { buildDownloadFilename, downloadFilenameWord } from '../utils/downloadFilename';
import { formatCompanionCell, type CompanionItemsByKind } from './companions';
import { getLocalizedCropColumns, LIST_CELL_SEPARATOR } from './spreadsheetColumns';
import { formatTimingWindows, windowsOfKind } from './timingWindows';
import type { TimingWindowKind } from '../api/types';
import { formatIsoDate } from '../utils/isoDate';
import { downloadTabularFile } from '../export/tabularFile';
import type { SpreadsheetFormat } from './spreadsheetTypes';
import { CROP_REF_KEY, cropRefs as buildCropRefs, exchangeHeader, exchangeSheets } from './cropExchangeColumns';
import type { TabularSheet } from '../export/tabularSheet';
import { workbookSheets } from './cropWorkbook';

export type SpreadsheetExportFormat = SpreadsheetFormat;

type SheetT = (key: string, options?: Record<string, unknown>) => string;

/** The canonical text of the crop's own windows of the column's kind (`<kind>_windows`). */
const formatWindowCell = (crop: Crop, columnKey: string, t: SheetT): string | null => {
  const kind = columnKey.replace(/_windows$/, '') as TimingWindowKind;
  const text = formatTimingWindows(windowsOfKind(crop.timing_windows, kind), t);
  return text || null;
};

/**
 * The culture rows. With `cropRefs` (the multi-table export, #2000) each row
 * starts with its export-local key and the names-only supplier column is left
 * out, because the offers table lists every supplier.
 */
function* cropSheetRows(
  crops: Crop[],
  t: SheetT,
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
  companionNoteLanguage = 'de',
  cropRefs?: readonly string[],
): Generator<(string | number | null)[]> {
  const relevantProperties = new Set(crops.flatMap((crop) => Object.keys(specificPropertyDefinitions(crop.specific_property_profile))));
  const cropColumns = getLocalizedCropColumns(t).filter((column) => (!column.key.startsWith(SPECIFIC_PROPERTY_PREFIX)
    || relevantProperties.has(column.key.slice(SPECIFIC_PROPERTY_PREFIX.length)))
    && !(cropRefs && column.key === 'supplier_names'));
  const headers = cropColumns.map(col => col.header);
  yield cropRefs ? [exchangeHeader(t, 'export.columns.cropKey', CROP_REF_KEY), ...headers] : headers;
  for (const [index, crop] of crops.entries()) {
    const portableCrop = toPortableCrop(crop, crop.id === undefined ? undefined : companionsByCrop?.get(crop.id));
    // The JSON format names the supplier `supplierName`; the sheet column is `supplier_name`.
    const portable: Record<string, unknown> = { ...portableCrop, supplier_name: portableCrop.supplierName };
    const cells = cropColumns.map((col) => {
      if (col.type === 'plantHealth') {
        if (crop.plant_health === undefined) return null;
        return JSON.stringify(crop.plant_health === null ? null : crop.plant_health.entries);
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

/**
 * Cultures, supplier offers, package sizes and the info table of the portable
 * export. A `workbook` (ODS, XLSX) adds navigation, dropdowns and editing help.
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
  const rows = cropSheetRows(crops, t, companionsByCrop, companionNoteLanguage, refs);
  return (workbook ? workbookSheets : exchangeSheets)(crops, refs, rows, t, exportedAt);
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
  crop?: Crop,
): string => {
  const extension = format === 'csv' ? 'zip' : format;
  if (scope === 'single' && crop) {
    const unknown = downloadFilenameWord(t, 'unknown');
    const supplier = slugifyFilenamePart(selectedSupplierName(crop) || crop.seed_supplier || '', unknown);
    const variety = slugifyFilenamePart(crop.variety ?? '', unknown);
    return buildDownloadFilename(t, 'crop', extension, [supplier, variety, formatIsoDate()]);
  }
  return buildDownloadFilename(t, 'cropExport', extension, [formatIsoDate()]);
};
