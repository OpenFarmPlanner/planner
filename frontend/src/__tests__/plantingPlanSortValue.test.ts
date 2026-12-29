import { describe, expect, it } from 'vitest';
import { getSortedRowIds } from '../components/data-grid/dataGridUtils';
import i18n from '../i18n';
import { cultivationTypeSelectOptions } from '../pages/usePlantingPlanHierarchy';
import { createPlantingPlanSortValueReader } from '../planting-plans/plantingPlanSortValue';
import type { PlanCultivationType } from '../api/types';

interface Row extends Record<string, unknown> {
  id: number;
  bed: number;
  crop: number;
  bedLabel: string;
  cropLabel: string;
  typeLabel: string;
  start?: string;
  expectedKg?: number | null;
}

const getValue = createPlantingPlanSortValueReader<Row>({
  getPlantingPatternLabel: () => null,
  getBedMetres: () => null,
  getDisplayedDate: (row) => row.start ?? null,
  getBedLabel: (row) => row.bedLabel,
  getCropLabel: (row) => row.cropLabel,
  getCultivationLabel: (row) => row.typeLabel,
  getPlanningTypeLabel: () => '',
  getSeasonStatusLabel: () => '',
  getExpectedHarvestKg: (row) => row.expectedKg ?? null,
});

// Bed and crop IDs deliberately run opposite to the alphabetical order.
const rows: Row[] = [
  { id: 1, bed: 1, crop: 30, bedLabel: 'Hof › Feld B › Beet 1', cropLabel: 'Tomate', typeLabel: 'Pflanzung', expectedKg: 40 },
  { id: 2, bed: 2, crop: 20, bedLabel: 'Hof › Feld A › Beet 10', cropLabel: 'Möhre', typeLabel: 'Direktsaat', expectedKg: 0.5 },
  { id: 3, bed: 3, crop: 10, bedLabel: 'Hof › Feld A › Beet 2', cropLabel: 'Bohne', typeLabel: 'Anzucht', expectedKg: 12 },
  { id: 4, bed: 0, crop: 40, bedLabel: '—', cropLabel: '—', typeLabel: '', expectedKg: null },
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

  it('sorts Rows by number, plans without rows last (#3210)', () => {
    const counted = [10, null, 2, 0].map((row_count, index) => ({ ...rows[index], id: index + 1, row_count }));
    expect(getSortedRowIds(counted, [{ field: 'row_count', sort: 'asc' }], getValue, 'de')).toEqual([3, 1, 2, 4]);
  });

  it('sorts Expected harvest numerically by kilograms, missing values last', () => {
    expect(sort('expected_harvest')).toEqual([2, 3, 1, 4]);
    expect(sort('expected_harvest', 'desc')).toEqual([4, 1, 3, 2]);
  });

  it('leaves other fields on their raw row value', () => {
    expect(getValue(rows[0], 'id')).toBe(1);
    expect(getValue({ ...rows[0], start: '2026-03-01' }, 'sowing_date')).toBe('2026-03-01');
  });
});

// #2926: the order follows the short label the cell shows, not the long menu label.
describe('planting-plan Cultivation type sort with the locale labels (#2926)', () => {
  type TypeRow = Record<string, unknown> & { id: PlanCultivationType };
  const typeRows: TypeRow[] = [
    { id: 'direct_sowing' }, { id: 'pre_cultivation' }, { id: 'purchased_transplant' },
  ];

  it.each([
    ['de', ['Direktsaat', 'Pfl. Zukauf', 'Pflanzung']],
    ['en', ['Bought-in', 'Direct sowing', 'Transplant']],
    ['fr', ['Plant. achat', 'Plantation', 'Semis direct']],
    ['es', ['Siembra directa', 'Trasp. compra', 'Trasplante']],
    ['it', ['Piantine acquistate', 'Semina diretta', 'Trapianto']],
    ['pt', ['Compradas', 'Sementeira direta', 'Transplantação']],
    ['nl', ['Directe zaai', 'Ingekocht', 'Uitplanten']],
    ['sv', ['Direktsådd', 'Inköpta', 'Utplantering']],
  ])('sorts the shown labels in order (%s)', async (language, expected) => {
    await i18n.loadLanguages(language);
    const options = cultivationTypeSelectOptions(i18n.getFixedT(language, 'plantingPlans'));
    const findOption = (row: TypeRow) => options.find((option) => option.value === row.id);
    const readValue = createPlantingPlanSortValueReader<TypeRow>({
      getPlantingPatternLabel: () => null,
      getBedMetres: () => null,
      getDisplayedDate: () => null,
      getBedLabel: () => '',
      getCropLabel: () => '',
      getCultivationLabel: (row) => findOption(row)?.shortLabel ?? '',
      getPlanningTypeLabel: () => '',
      getSeasonStatusLabel: () => '',
      getExpectedHarvestKg: () => null,
    });
    const shown = (direction: 'asc' | 'desc') => getSortedRowIds(
      typeRows, [{ field: 'cultivation_type', sort: direction }], readValue, language,
    ).map((id) => findOption({ id: id as PlanCultivationType })?.shortLabel);

    expect(shown('asc')).toEqual(expected);
    expect(shown('desc')).toEqual([...expected].reverse());
  });
});
