/**
 * Formulas the workbook writers generate for navigation and lookups. They are
 * built from this small expression tree, never from user text: text nodes
 * become quoted string literals and sheet names quoted references, so a
 * value such as "=HYPERLINK(...)" in a cell stays literal text. One tree
 * renders to the XLSX (Excel A1) and the ODS (OpenFormula) syntax.
 */
export type FormulaFunction = 'COUNTIF' | 'FIND' | 'HYPERLINK' | 'IF' | 'IFERROR' | 'INDEX' | 'LEFT' | 'MATCH';

export type FormulaExpr =
  | { op: 'text'; value: string }
  | { op: 'number'; value: number }
  /** A cell of the formula's own row and sheet. */
  | { op: 'cell'; col: number }
  /** An absolute range within one column of a sheet. */
  | { op: 'column'; sheet: string; col: number; firstRow: number; lastRow: number }
  | { op: 'call'; name: FormulaFunction; args: FormulaExpr[] }
  | { op: 'binary'; operator: '&' | '+' | '-' | '=' | '<>'; left: FormulaExpr; right: FormulaExpr };

/** A generated formula with the value it evaluates to at export, for readers that do not calculate. */
export interface TabularFormula {
  readonly formula: FormulaExpr;
  readonly value: string | number;
  /** Shown as a clickable link (HYPERLINK cells). */
  readonly link?: boolean;
}

export const isTabularFormula = (value: unknown): value is TabularFormula => (
  typeof value === 'object' && value !== null && !(value instanceof Date) && 'formula' in value
);

/** The last worksheet row of both formats. */
export const MAX_SHEET_ROW = 1_048_576;

export const text = (value: string): FormulaExpr => ({ op: 'text', value });
export const num = (value: number): FormulaExpr => ({ op: 'number', value });
export const cell = (col: number): FormulaExpr => ({ op: 'cell', col });
export const column = (sheet: string, col: number, firstRow = 1, lastRow = MAX_SHEET_ROW): FormulaExpr => (
  { op: 'column', sheet, col, firstRow, lastRow }
);
export const call = (name: FormulaFunction, ...args: FormulaExpr[]): FormulaExpr => ({ op: 'call', name, args });
export const binary = (operator: '&' | '+' | '-' | '=' | '<>', left: FormulaExpr, right: FormulaExpr): FormulaExpr => (
  { op: 'binary', operator, left, right }
);
export const concat = (...parts: FormulaExpr[]): FormulaExpr => parts.reduce((left, right) => binary('&', left, right));

export function columnLetter(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

const quotedText = (value: string): string => `"${value.replace(/"/g, '""')}"`;
const quotedSheet = (sheet: string): string => `'${sheet.replace(/'/g, "''")}'`;

/** The in-workbook link target of a cell, as both Excel and LibreOffice follow it. */
export const internalLinkPrefix = (sheet: string, col: number): string => `#${quotedSheet(sheet)}!${columnLetter(col)}`;

export type FormulaSyntax = 'xlsx' | 'ods';

function render(expr: FormulaExpr, row: number, syntax: FormulaSyntax): string {
  switch (expr.op) {
    case 'text':
      return quotedText(expr.value);
    case 'number':
      if (!Number.isFinite(expr.value)) throw new Error('Invalid formula number.');
      return String(expr.value);
    case 'cell':
      return syntax === 'xlsx' ? `${columnLetter(expr.col)}${row}` : `[.${columnLetter(expr.col)}${row}]`;
    case 'column': {
      const letter = columnLetter(expr.col);
      return syntax === 'xlsx'
        ? `${quotedSheet(expr.sheet)}!$${letter}$${expr.firstRow}:$${letter}$${expr.lastRow}`
        : `[$${quotedSheet(expr.sheet)}.$${letter}$${expr.firstRow}:.$${letter}$${expr.lastRow}]`;
    }
    case 'call':
      return `${expr.name}(${expr.args.map(arg => render(arg, row, syntax)).join(syntax === 'xlsx' ? ',' : ';')})`;
    case 'binary':
      return `(${render(expr.left, row, syntax)}${expr.operator}${render(expr.right, row, syntax)})`;
  }
}

/** The formula text of a cell in `row` (1-based): without "=" for XLSX, with the "of:=" namespace for ODS. */
export function renderFormula(expr: FormulaExpr, row: number, syntax: FormulaSyntax): string {
  const body = render(expr, row, syntax);
  return syntax === 'xlsx' ? body : `of:=${body}`;
}
