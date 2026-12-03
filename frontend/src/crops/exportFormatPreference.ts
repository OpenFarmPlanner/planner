import { DEFAULT_TABULAR_FORMAT, TABULAR_FORMATS, readExportFormat, saveExportFormat } from '../export/tabularFormats';

export const CROP_EXPORT_FORMATS = [...TABULAR_FORMATS, 'json'] as const;
export type CropExportFormat = typeof CROP_EXPORT_FORMATS[number];

export const DEFAULT_EXPORT_FORMAT: CropExportFormat = DEFAULT_TABULAR_FORMAT;
const EXPORT_FORMAT_STORAGE_KEY = 'ofp.crops.exportFormat';

export function readStoredExportFormat(unavailableFallback = DEFAULT_EXPORT_FORMAT): CropExportFormat {
  return readExportFormat(EXPORT_FORMAT_STORAGE_KEY, CROP_EXPORT_FORMATS, DEFAULT_EXPORT_FORMAT, unavailableFallback);
}

export function storeExportFormat(format: CropExportFormat): boolean {
  return saveExportFormat(EXPORT_FORMAT_STORAGE_KEY, format);
}
