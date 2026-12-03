/** Spreadsheet formats supported by crop import and export. */
export type { TabularFormat as SpreadsheetFormat } from '../export/tabularFormats';

/** A scalar value that can be represented in a spreadsheet cell. */
export type SpreadsheetCell = string | number | boolean | null;

/** Tabular spreadsheet content, represented as rows of scalar cells. */
export type SpreadsheetRows = SpreadsheetCell[][];
