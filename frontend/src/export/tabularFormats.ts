export const TABULAR_FORMATS = ['ods', 'xlsx', 'csv'] as const;
export type TabularFormat = typeof TABULAR_FORMATS[number];
export const DEFAULT_TABULAR_FORMAT = TABULAR_FORMATS[0];

export const TABULAR_MIME: Record<TabularFormat, string> = {
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv;charset=utf-8',
};

export function readExportFormat<F extends string>(
  storageKey: string, formats: readonly F[], defaultFormat: F, unavailableFallback = defaultFormat,
): F {
  try {
    const stored = window.localStorage.getItem(storageKey);
    return formats.find(format => format === stored) ?? defaultFormat;
  } catch {
    return unavailableFallback;
  }
}

export function saveExportFormat(storageKey: string, format: string): boolean {
  try {
    window.localStorage.setItem(storageKey, format);
    return true;
  } catch {
    return false;
  }
}

export class TabularSizeError extends Error {}
