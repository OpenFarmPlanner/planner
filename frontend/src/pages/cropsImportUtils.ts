import type { TFunction } from 'i18next';
import { parseCropImportJson, UnsupportedCropExportVersionError } from '../crops/importUtils';
import type { SeedRateUnit, SeedRateUnitConstraints } from '../api/types';
import { seedRateValueViolatesConstraint } from '../crops/seedRateConstraints';
import { CROP_COLUMNS } from '../crops/spreadsheetColumns';
import { INHERIT_DISPLAY_COLOR } from '../crops/displayColor';
import { getLanguageDisplayName } from '../i18n/languages';
import { SUPPLIER_IMPORT_ERROR_KEYS, type ImportDiffEntry, type ImportFailedEntry } from './cropsPageUtils';
import { formatOfferDiffChange, importMeasurements, isOfferDiffChange } from './cropImportOffers';
import { formatHistoryChangeValue, getCropFieldLabel } from './cropsHistoryUtils';

type Translator = (key: string, options?: Record<string, unknown>) => string;

export function formatImportRowRanges(rows: number[], language: string): string {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const format = new Intl.NumberFormat(language);
  const ranges: string[] = [];
  for (let index = 0; index < sorted.length; index++) {
    const start = sorted[index];
    let end = start;
    while (sorted[index + 1] === end + 1) end = sorted[++index];
    ranges.push(start === end ? format.format(start) : `${format.format(start)}–${format.format(end)}`);
  }
  return ranges.join(', ');
}

export type ImportEntryPartition = {
  validEntries: Record<string, unknown>[];
  invalidEntries: string[];
  rowNumbers: number[];
  invalidRowNumbers: number[];
};

export type ImportAnalysisResult =
  | {
      status: 'ready';
      originalCount: number;
      validEntries: Record<string, unknown>[];
      rowNumbers: number[];
      invalidEntries: string[];
    }
  | {
      status: 'error';
      errorKey: 'import.errors.notArray' | 'import.errors.noValidEntries' | 'import.errors.parse'
        | 'import.errors.unsupportedVersion';
      originalCount: number;
      invalidEntries: string[];
    };

export const partitionImportEntries = (
  entries: unknown[],
  t: Translator,
  sourceRowNumbers?: number[],
): ImportEntryPartition => {
  const invalidEntries: string[] = [];
  const validEntries: Record<string, unknown>[] = [];
  const rowNumbers: number[] = [];
  const invalidRowNumbers: number[] = [];

  entries.forEach((entry, index) => {
    const nameValue = (entry as { name?: unknown } | null)?.name;
    const row = sourceRowNumbers?.[index] ?? index + 1;
    if (typeof nameValue === 'string' && nameValue.trim().length > 0) {
      validEntries.push(entry as Record<string, unknown>);
      rowNumbers.push(row);
    } else {
      invalidEntries.push(`${t('import.invalidEntry')} ${row}`);
      invalidRowNumbers.push(row);
    }
  });

  return { validEntries, invalidEntries, rowNumbers, invalidRowNumbers };
};

export const analyzeCropImportJson = (
  jsonString: string,
  t: Translator,
): ImportAnalysisResult => {
  try {
    const { entries, originalCount, rowNumbers: sourceRows, skippedRowNumbers } = parseCropImportJson(jsonString);

    if (originalCount === 0) {
      return {
        status: 'error',
        errorKey: 'import.errors.notArray',
        originalCount,
        invalidEntries: [],
      };
    }

    const { validEntries, rowNumbers, invalidRowNumbers } = partitionImportEntries(entries, t, sourceRows);
    const invalidEntries = [...skippedRowNumbers, ...invalidRowNumbers].sort((a, b) => a - b)
      .map(row => `${t('import.invalidEntry')} ${row}`);

    if (validEntries.length === 0) {
      return {
        status: 'error',
        errorKey: 'import.errors.noValidEntries',
        originalCount,
        invalidEntries,
      };
    }

    return {
      status: 'ready',
      originalCount,
      validEntries,
      rowNumbers,
      invalidEntries,
    };
  } catch (error) {
    return {
      status: 'error',
      errorKey: error instanceof UnsupportedCropExportVersionError
        ? 'import.errors.unsupportedVersion' : 'import.errors.parse',
      originalCount: 0,
      invalidEntries: [],
    };
  }
};

export const readFileAsText = (file: File): Promise<string> => (
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('File could not be read'));
    reader.readAsText(file);
  })
);

type ImportDiffChange = ImportDiffEntry;

const NUMERIC_IMPORT_FIELDS = new Set(
  CROP_COLUMNS.filter((column) => column.type === 'number').map((column) => column.key),
);

/** Decimal fields come back as strings ("1.30"); show them like the imported numbers. */
const toDisplayValue = (value: unknown, field: string): unknown => {
  if (NUMERIC_IMPORT_FIELDS.has(field) && typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : value;
  }
  return value;
};

export const formatImportValue = (value: unknown, field: string, t: TFunction<'crops'>): string => {
  if (field === 'display_color' && value === INHERIT_DISPLAY_COLOR) return t('form.colorInherited');
  if (field === 'supplier_names' && Array.isArray(value) && value.length) return JSON.stringify(value);
  return formatHistoryChangeValue(toDisplayValue(value, field), field, t, importMeasurements(t));
};

const COMPANION_COLUMN_KEYS: Record<string, string> = Object.fromEntries(
  CROP_COLUMNS.filter((column) => column.type === 'companions').map((column) => [column.key, column.headerKey]),
);

/**
 * "Gute Nachbarn: Basilikum wird ergänzt", or a note the import replaces; a
 * note in another language than `language`, the UI's, names that language.
 */
const formatCompanionDiffChange = (change: ImportDiffChange, t: TFunction<'crops'>, language: string): string => {
  const column = t(COMPANION_COLUMN_KEYS[change.field]);
  const name = change.neighbour ?? '';
  if (change.action === 'add') return t('companions.import.previewAdded', { column, name });
  const note = (value: unknown) => (typeof value === 'string' && value ? value : t('history.emptyValue'));
  const values = { column, name, current: note(change.current), new: note(change.new) };
  if (!change.language || change.language === language) return t('companions.import.previewNoteChanged', values);
  return t('companions.import.previewNoteChangedIn', {
    ...values, language: getLanguageDisplayName(change.language, language),
  });
};

/** One changed value as a line; `language` is the UI language the dialog shows. */
export const formatImportDiffChange = (change: ImportDiffChange, t: TFunction<'crops'>, language: string): string => {
  if (isOfferDiffChange(change)) return formatOfferDiffChange(change, t);
  if (change.field in COMPANION_COLUMN_KEYS) return formatCompanionDiffChange(change, t, language);
  if (change.field === 'image_file_id') {
    if (!change.current) return t('import.imageAdded');
    return change.new ? t('import.imageReplaced') : t('import.imageRemoved');
  }
  return `${getCropFieldLabel(change.field, t, importMeasurements(t))}: ${formatImportValue(change.current, change.field, t)}`
    + ` → ${formatImportValue(change.new, change.field, t)}`;
};

const SEED_RATE_UNIT_FIELD_BY_VALUE_FIELD: Record<string, string> = {
  seed_rate_direct_value: 'seed_rate_direct_unit',
  seed_rate_pre_cultivation_value: 'seed_rate_pre_cultivation_unit',
};

/** The crop form's own message when its rule explains the rejection, else none. */
const knownRuleMessage = (
  field: string,
  importData: Record<string, unknown>,
  t: TFunction<'crops'>,
  seedRateConstraints?: Partial<SeedRateUnitConstraints> | null,
): string | null => {
  const unitField = SEED_RATE_UNIT_FIELD_BY_VALUE_FIELD[field];
  if (
    unitField
    && seedRateValueViolatesConstraint(importData[field], importData[unitField] as SeedRateUnit, seedRateConstraints)
  ) {
    return t('form.seedRateValueWholeNumberRequired');
  }
  return null;
};

const IMPORT_ERROR_CODE_KEYS: Record<string, string> = {
  not_sent: 'import.errors.notSent', unknown: 'import.errors.unknown',
  companions_not_sent: 'import.errors.companionsNotSent', companions_unknown: 'import.errors.companionsUnknown',
  invalid_crop_import_reference: 'import.errors.invalidReference',
  ...SUPPLIER_IMPORT_ERROR_KEYS,
  companion_notes_invalid: 'companions.import.invalid',
  legacy_companion_import_limit: 'companions.import.legacyLimit',
  specific_properties_invalid: 'specificProperties.importInvalid',
  invalid_color: 'form.displayColorError',
  color_inherit_requires_variety: 'import.colorInheritRequiresVariety',
  growing_method_name_duplicate: 'growingMethods.errors.nameDuplicate',
};

/** The message key of an import error code the UI explains, if any. */
export const importErrorCodeKey = (code: string | undefined): string | undefined => (
  code ? IMPORT_ERROR_CODE_KEYS[code] : undefined
);

/**
 * One localized line per rejected field. Backend validation messages are
 * technical English, so a line names the field and either the rule it broke
 * (when the crop form knows it) or the rejected value.
 */
export const formatImportFailure = (
  entry: ImportFailedEntry,
  t: TFunction<'crops'>,
  seedRateConstraints?: Partial<SeedRateUnitConstraints> | null,
): string => {
  const codeKey = importErrorCodeKey(entry.error_code);
  if (codeKey) return t(codeKey);
  const importData = entry.importData ?? {};
  const fieldErrors = typeof entry.error === 'object' && entry.error !== null ? Object.keys(entry.error) : [];
  const lines = fieldErrors
    .filter((field) => field in importData)
    .map((field) => {
      const label = getCropFieldLabel(field, t, importMeasurements(t));
      const rule = knownRuleMessage(field, importData, t, seedRateConstraints);
      return rule
        ? `${label}: ${rule}`
        : t('import.invalidFieldValue', { field: label, value: formatImportValue(importData[field], field, t) });
    });
  return lines.length > 0 ? lines.join('; ') : t('import.errors.rowFailed');
};
