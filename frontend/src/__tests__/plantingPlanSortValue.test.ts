import { describe, expect, it } from 'vitest';
import { getSortedRowIds } from '../components/data-grid/dataGridUtils';
import { createPlantingPlanSortValueReader } from '../planting-plans/plantingPlanSortValue';

interface Row extends Record<string, unknown> {
  id: number;
  bed: number;
  crop: number;
  bedLabel: string;
  cropLabel: string;
  typeLabel: string;
  start?: string;
}

const getValue = createPlantingPlanSortValueReader<Row>({
  getPlantingPatternLabel: () => null,
  getBedMetres: () => null,
  getDisplayedDate: (row) => row.start ?? null,
  getBedLabel: (row) => row.bedLabel,
  getCropLabel: (row) => row.cropLabel,
  getCultivationTypeLabel: (row) => row.typeLabel,
  getPlanningTypeLabel: () => '',
  getSeasonStatusLabel: () => '',
});

// Bed and crop IDs deliberately run opposite to the alphabetical order.
const rows: Row[] = [
  { id: 1, bed: 1, crop: 30, bedLabel: 'Hof › Feld B › Beet 1', cropLabel: 'Tomate', typeLabel: 'Pflanzung' },
  { id: 2, bed: 2, crop: 20, bedLabel: 'Hof › Feld A › Beet 10', cropLabel: 'Möhre', typeLabel: 'Direktsaat' },
  { id: 3, bed: 3, crop: 10, bedLabel: 'Hof › Feld A › Beet 2', cropLabel: 'Bohne', typeLabel: 'Anzucht' },
  { id: 4, bed: 0, crop: 40, bedLabel: '—', cropLabel: '—', typeLabel: '' },
];

describe('planting-plan sort values (#2862)', () => {
  const sort = (field: string, sort: 'asc' | 'desc' = 'asc') =>
    getSortedRowIds(rows, [{ field, sort }], getValue, 'de');

  it('sorts Location by its shown path with natural numbers, unassigned last', () => {
    expect(sort('bed')).toEqual([3, 2, 1, 4]);
  });

  it('reverses the Location order descending (empty values follow the existing grid placement)', () => {
    expect(sort('bed', 'desc')).toEqual([4, 1, 2, 3]);
  });

  it('sorts Crop by the shown name instead of the crop ID', () => {
    expect(sort('crop')).toEqual([3, 2, 1, 4]);
  });

  it('sorts Cultivation type by the translated label', () => {
    expect(sort('cultivation_type')).toEqual([3, 2, 1, 4]);
  });

  it('leaves other fields on their raw row value', () => {
    expect(getValue(rows[0], 'id')).toBe(1);
    expect(getValue({ ...rows[0], start: '2026-03-01' }, 'sowing_date')).toBe('2026-03-01');
  });
});
