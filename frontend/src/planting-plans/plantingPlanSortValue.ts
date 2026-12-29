import { PLANTING_PLAN_DATE_COLUMNS, type PlantingPlanDateColumn } from './plantingPlanActualDates';

/** Readers that turn a planting-plan row into the value its column shows. */
export interface PlantingPlanSortReaders<Row> {
  getPlantingPatternLabel: (row: Row) => string | null;
  getBedMetres: (row: Row) => number | null;
  getDisplayedDate: (row: Row, field: PlantingPlanDateColumn) => unknown;
  getBedLabel: (row: Row) => string;
  getCropLabel: (row: Row) => string;
  /** The cultivation type with the plan's growing method, as the cell shows them. */
  getCultivationLabel: (row: Row) => string;
  getPlanningTypeLabel: (row: Row) => string;
  getSeasonStatusLabel: (row: Row) => string;
  getExpectedHarvestKg: (row: Row) => number | null;
}

// The placeholder shown for an unassigned value must sort like an empty cell.
const EMPTY_PLACEHOLDER = '—';

const shownTextOrNull = (label: string): string | null => (
  label === '' || label === EMPTY_PLACEHOLDER ? null : label
);

/**
 * Builds the sort-value reader of the planting-plan grid. The shared grid sorts
 * rows itself (server sorting mode), so a column that displays a looked-up
 * label sorts by that label here, not by the stored ID or enum value.
 */
export const createPlantingPlanSortValueReader = <Row extends Record<string, unknown>>(
  readers: PlantingPlanSortReaders<Row>,
): ((row: Row, field: string) => unknown) => (row, field) => {
    switch (field) {
      case 'planting_pattern': return readers.getPlantingPatternLabel(row);
      // A row count of 0 is shown as empty.
      case 'row_count': return row.row_count || null;
      case 'bed_metres': return readers.getBedMetres(row);
      case 'bed': return shownTextOrNull(readers.getBedLabel(row));
      case 'crop': return shownTextOrNull(readers.getCropLabel(row));
      case 'cultivation_type': return shownTextOrNull(readers.getCultivationLabel(row));
      case 'planning_type': return shownTextOrNull(readers.getPlanningTypeLabel(row));
      case 'season_status': return shownTextOrNull(readers.getSeasonStatusLabel(row));
      case 'expected_harvest': return readers.getExpectedHarvestKg(row);
      default:
        return PLANTING_PLAN_DATE_COLUMNS.includes(field as PlantingPlanDateColumn)
          ? readers.getDisplayedDate(row, field as PlantingPlanDateColumn) : row[field];
    }
  };
