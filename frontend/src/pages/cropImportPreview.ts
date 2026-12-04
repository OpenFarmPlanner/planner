import { importErrorCodeKey } from './cropsImportUtils';
import {
  buildCompanionPreviewErrors,
  buildCompanionPreviewWarning,
  buildSpecificPropertyPreviewErrors,
  buildSupplierNamesPreviewErrors,
  buildTimingWindowPreviewWarnings,
  type ImportPreviewResult,
} from './cropsPageUtils';

type Translator = (key: string, options?: Record<string, unknown>) => string;

/** The preview's rows by what importing them does (#2109). */
export type CropImportPreviewGroups = {
  /** New crops the import adds. */
  created: ImportPreviewResult[];
  /** Existing crops the file changes; they are updated once the user confirms. */
  changed: ImportPreviewResult[];
  /** Existing crops the file states as they are; apply skips them unless they changed since. */
  unchanged: ImportPreviewResult[];
  /** Later rows of a crop the file already named; skipped. */
  duplicates: ImportPreviewResult[];
  /** Rows the import rejects. */
  rejected: ImportPreviewResult[];
};

/**
 * An existing crop whose row would change nothing. The backend's diff decides,
 * the one the preview has always shown as "no changes": it covers every
 * imported value, timing windows, supplier data and the neighbours.
 */
export const isUnchangedImportRow = (result: ImportPreviewResult): boolean => (
  result.status === 'update_candidate' && !result.error && !result.diff?.length
);

export function groupImportPreview(results: ImportPreviewResult[]): CropImportPreviewGroups {
  const groups: CropImportPreviewGroups = { created: [], changed: [], unchanged: [], duplicates: [], rejected: [] };
  for (const result of results) {
    if (result.status === 'duplicate') groups.duplicates.push(result);
    else if (result.error) groups.rejected.push(result);
    else if (result.status === 'create') groups.created.push(result);
    else if (isUnchangedImportRow(result)) groups.unchanged.push(result);
    else groups.changed.push(result);
  }
  return groups;
}

/** Whether starting the import would add or change anything. */
export const hasActionableImportRows = (results: ImportPreviewResult[]): boolean => (
  results.some(result => !result.error && (result.status === 'create'
    || (result.status === 'update_candidate' && !isUnchangedImportRow(result))))
);

/**
 * Every valid row already matches its crop and nothing in the file was
 * rejected, skipped as a duplicate or left unread: the import has nothing to do.
 * A neighbour the file names with the other kind than the stored one is
 * unchanged too, but no match, so it is never called current.
 */
export const isImportPreviewCurrent = (groups: CropImportPreviewGroups, invalidEntries: string[]): boolean => (
  groups.unchanged.length > 0 && invalidEntries.length === 0 && groups.created.length === 0
  && groups.changed.length === 0 && groups.duplicates.length === 0 && groups.rejected.length === 0
  && groups.unchanged.every(result => !result.companions?.conflicts?.length)
);

/** One line per rejected row: its specific reason where the UI knows one. */
const rejectedRowMessage = (result: ImportPreviewResult, row: number, t: Translator): string => {
  const rowNumber = () => row;
  const specific = [
    ...buildCompanionPreviewErrors([result], rowNumber, t),
    ...buildSpecificPropertyPreviewErrors([result], rowNumber, t),
    ...buildSupplierNamesPreviewErrors([result], rowNumber, t),
  ][0];
  if (specific) return specific;
  const reason = importErrorCodeKey(result.error_code);
  return `${t('import.invalidEntry')} ${row}${reason ? `. ${t(reason)}` : ''}`;
};

export type ImportPreviewMessages = {
  /** Rows the file or the import rejects; they are not imported. */
  invalidEntries: string[];
  /** Values the import drops or keeps differently while it imports the row. */
  warnings: string[];
};

/**
 * Sorts the preview's messages so a warning never counts as an invalid entry
 * (#2109): a neighbour kept as text or a dropped cell still imports its row.
 * `file` holds what reading the file found before the preview request.
 */
export function buildImportPreviewMessages(
  results: ImportPreviewResult[],
  rowNumberOf: (index: number) => number,
  t: Translator,
  file: Partial<ImportPreviewMessages> = {},
): ImportPreviewMessages {
  const companionWarning = buildCompanionPreviewWarning(results, t);
  return {
    invalidEntries: [
      ...file.invalidEntries ?? [],
      ...results.filter(result => result.error && result.status !== 'duplicate')
        .map(result => rejectedRowMessage(result, rowNumberOf(result.index), t)),
    ],
    warnings: [
      ...file.warnings ?? [],
      ...companionWarning ? [companionWarning] : [],
      ...buildTimingWindowPreviewWarnings(results, rowNumberOf, t),
    ],
  };
}
