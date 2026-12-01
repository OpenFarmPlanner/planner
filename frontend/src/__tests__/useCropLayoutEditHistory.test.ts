import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { PlantingPlan } from '../api/types';
import { useCropLayoutEdit } from '../pages/useCropLayoutEdit';

vi.mock('../api/api', () => ({ plantingPlanAPI: { patch: vi.fn() } }));
vi.mock('../i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const plan = {
  id: 7, crop_name: 'Salat',
  layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 },
} as unknown as PlantingPlan & { id: number };

describe('crop-layout draft history', () => {
  it('counts a whole gesture and each typed field as one step', () => {
    const { result } = renderHook(() => useCropLayoutEdit(() => undefined));
    act(() => { result.current.start(plan, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.beginGesture(); });
    act(() => { result.current.changeByGesture({ xM: 0.2, yM: 0, widthM: 1, lengthM: 2 }); });
    act(() => { result.current.changeByGesture({ xM: 0.5, yM: 0.3, widthM: 1, lengthM: 2 }); });
    act(() => { result.current.endGesture(); });
    act(() => { result.current.change({ xM: 0.5, yM: 0.3, widthM: 1.2, lengthM: 2 }); });
    act(() => { result.current.change({ xM: 0.5, yM: 0.3, widthM: 1.25, lengthM: 2 }); });
    act(() => { result.current.endTyping(); });
    expect(result.current.edit?.history?.past).toHaveLength(2);
    act(() => { result.current.undo(); });
    expect(result.current.edit?.values).toEqual({ xM: 0.5, yM: 0.3, widthM: 1, lengthM: 2 });
    act(() => { result.current.undo(); });
    expect(result.current.edit?.values).toEqual({ xM: 0, yM: 0, widthM: 1, lengthM: 2 });
    act(() => { result.current.redo(); });
    expect(result.current.edit?.values.xM).toBe(0.5);
  });

  it('records nothing for a gesture that did not move, and Escape drops the history', () => {
    const { result } = renderHook(() => useCropLayoutEdit(() => undefined));
    act(() => { result.current.start(plan, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.beginGesture(); });
    act(() => { result.current.endGesture(); });
    expect(result.current.canUndo).toBe(false);
    act(() => { result.current.change({ xM: 0.4, yM: 0, widthM: 1, lengthM: 2 }); });
    act(() => { result.current.escape(); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.edit?.values.xM).toBe(0);
  });
});
