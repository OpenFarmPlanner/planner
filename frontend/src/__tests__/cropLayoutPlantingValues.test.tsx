import { describe, expect, it, vi } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import type { PlantingPlan } from '../api/types';
import { GraphicalCropLayoutValues } from '../pages/GraphicalCropLayoutValues';
import { cropLayoutPlantingValues, savedPlantingValues } from '../pages/cropLayoutPlantingValues';
import { useCropLayoutEdit } from '../pages/useCropLayoutEdit';

vi.mock('../api/api', () => ({ plantingPlanAPI: {} }));

const carrot = {
  id: 7, crop_name: 'Karotte', updated_at: '2026-05-01T10:00:00Z', bed: 2,
  area_usage_sqm: 2, row_count: 4, row_length_m: '2.00', planned_row_metres: 8, plants_count: 80, plant_count_method: 'rows',
  layout_spacing: { in_row_m: 0.1, row_m: 0.25 },
  layout: { kind: 'rows', direction: 'along_length', x_m: 0, y_m: 0, width_m: 1, length_m: 2 },
} as unknown as PlantingPlan & { id: number };

describe('planting values of a crop layout draft (#2348)', () => {
  it('derives area, rows, row metres and plants from the draft like the canvas', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(carrot, { widthM: 3, lengthM: 6 }, 1); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toEqual(savedPlantingValues(carrot));
    act(() => { result.current.change({ ...result.current.edit!.values, widthM: 2, lengthM: 4 }); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toEqual({
      areaSqm: 8, rowCount: 8, rowLengthM: 4, rowMetres: 32, plants: 320,
    });
    act(() => { result.current.change({ ...result.current.edit!.values, plantLimit: 100 }); });
    expect(cropLayoutPlantingValues(result.current.edit!)).toMatchObject({ rowCount: 3, rowLengthM: 4, rowMetres: 10, plants: 100 });
  });

  it('estimates the plants of a resized area without rows and keeps the saved count otherwise', () => {
    const area = { ...carrot, row_count: null, row_length_m: null, planned_row_metres: null, plant_count_method: 'area',
      plants_count: 30, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 } } as unknown as typeof carrot;
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(area, { widthM: 3, lengthM: 6 }, 1); });
    expect(cropLayoutPlantingValues(result.current.edit!, { plantsPerSqm: 12 })).toEqual({
      areaSqm: 2, rowCount: null, rowLengthM: null, rowMetres: null, plants: 30,
    });
    act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 3 }); });
    expect(cropLayoutPlantingValues(result.current.edit!, { plantsPerSqm: 12 })).toMatchObject({ areaSqm: 3, plants: 36 });
    expect(cropLayoutPlantingValues(result.current.edit!)).toMatchObject({ areaSqm: 3, plants: null });
  });

  it('shows each changed value as saved → proposed and every unchanged value once', () => {
    render(<GraphicalCropLayoutValues saved={savedPlantingValues(carrot)}
      current={{ areaSqm: 8, rowCount: 8, rowLengthM: 4, rowMetres: 32, plants: 80 }} />);
    const section = screen.getByRole('region', { name: 'Anbauwerte' });
    expect(section).toHaveTextContent('Fläche: 2 → 8 m²');
    expect(section).toHaveTextContent('Reihen: 4 → 8');
    expect(section).toHaveTextContent('Länge je Reihe: 2 → 4 m');
    expect(section).toHaveTextContent('Reihenmeter insgesamt: 8 → 32 m');
    expect(screen.getByText('Pflanzen für die Bedarfsberechnung: 80')).not.toHaveAttribute('data-changed');
    expect(screen.getByText('Reihen: 4 → 8')).toHaveAttribute('data-changed', 'true');
  });

  it('leaves out values that do not apply and a single row length that repeats its total', () => {
    const { rerender } = render(<GraphicalCropLayoutValues saved={null}
      current={{ areaSqm: 1.5, rowCount: null, rowLengthM: null, rowMetres: null, plants: null }} />);
    expect(screen.getByRole('region', { name: 'Anbauwerte' }).textContent).toBe('AnbauwerteFläche: 1,5 m²');
    rerender(<GraphicalCropLayoutValues saved={null}
      current={{ areaSqm: 0.6, rowCount: 1, rowLengthM: 3, rowMetres: 3, plants: 12 }} />);
    expect(screen.queryByText(/Länge je Reihe/)).not.toBeInTheDocument();
    expect(screen.getByText('Reihenmeter insgesamt: 3 m')).toBeInTheDocument();
  });
});
