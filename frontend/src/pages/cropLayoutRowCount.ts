import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import { preferredRowDirection, spreadRowSpacing, type RowDirection } from '../planting-plans/plantLayouts';

/**
 * Row spacing and row count of a row pattern (#2662): the value entered last stays fixed and the other
 * adapts. A fixed row count (`requestedRows`) spreads its rows across the unchanged rectangle and
 * derives `rowSpacingM`; otherwise the spacing is fixed and the count follows from the rectangle.
 * The values are the subset of the crop-layout draft these rules read.
 */
export interface RowCountValues {
  xM: number | null;
  yM: number | null;
  widthM: number | null;
  lengthM: number | null;
  direction?: RowDirection;
  rowsDisabled?: true;
  requestedRows?: number | null;
  angleDeg?: number;
  inRowSpacingM?: number | null;
  rowSpacingM?: number | null;
  marginM?: number | null;
  marginWidthM?: number | null;
  marginLengthM?: number | null;
  plantDiameterM?: number | null;
  plantLimit?: number | null;
}

export const MAX_ROW_COUNT = 32767;

const SPREAD_INPUTS = [
  'requestedRows', 'widthM', 'lengthM', 'marginM', 'marginWidthM', 'marginLengthM', 'plantDiameterM',
] as const;

const rowDirectionOf = ({ direction, lengthM, widthM }: RowCountValues) => (
  direction ?? preferredRowDirection(lengthM, widthM));

const hasInvalidMargins = (values: RowCountValues) => (
  values.marginM === null || values.marginWidthM === null || values.marginLengthM === null || values.plantDiameterM === null);

/**
 * `values` after an edit of `before`: while the row count is fixed, a change of the count, the size, the
 * direction or the margins spreads the rows again. The spacing stays as it is when the rows cannot be
 * placed, so the problem shows the unplaceable count instead of an invented spacing.
 */
export function withSpreadRows<T extends RowCountValues>(before: T, values: T, grid: MetreGrid = METRIC_GRID): T {
  const { requestedRows, widthM, lengthM } = values;
  if (!requestedRows || values.rowsDisabled || values.angleDeg !== undefined || widthM === null || lengthM === null
    || hasInvalidMargins(values)) return values;
  const direction = rowDirectionOf(values);
  if (direction === rowDirectionOf(before) && SPREAD_INPUTS.every(key => before[key] === values[key])) return values;
  const rowSpacingM = spreadRowSpacing({
    widthM, lengthM, direction, rowCount: requestedRows, inRowSpacingM: values.inRowSpacingM,
    rowSpacingM: values.rowSpacingM, marginM: values.marginM, marginWidthM: values.marginWidthM,
    marginLengthM: values.marginLengthM, plantDiameterM: values.plantDiameterM ?? undefined, step: grid.spacingStep,
  });
  return rowSpacingM === null || rowSpacingM === values.rowSpacingM ? values : { ...values, rowSpacingM };
}

/**
 * A row count typed into its field. A valid count becomes the fixed value, an emptied field returns to
 * the automatic count, anything else is an invalid entry (null).
 */
export function withEnteredRowCount<T extends RowCountValues>(values: T, count: number | null | 'invalid'): T {
  if (count === null) {
    return { ...values, requestedRows: undefined,
      plantLimit: values.requestedRows === undefined ? values.plantLimit : undefined };
  }
  const valid = count !== 'invalid' && Number.isInteger(count) && count > 0 && count <= MAX_ROW_COUNT;
  return { ...values, plantLimit: undefined, requestedRows: valid ? count : null };
}

/** An entered row spacing is kept exactly and makes the row count automatic again. */
export function withEnteredRowSpacing<T extends RowCountValues>(values: T, rowSpacingM: number | null): T {
  return { ...values, rowSpacingM, requestedRows: undefined, plantLimit: values.requestedRows ? undefined : values.plantLimit };
}
