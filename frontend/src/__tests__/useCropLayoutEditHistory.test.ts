import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { PlantingPlan } from '../api/types';
import { cropLayoutFromEdit, cropLayoutRows, useCropLayoutEdit } from '../pages/useCropLayoutEdit';

const { previewMock, getMock } = vi.hoisted(() => ({ previewMock: vi.fn(), getMock: vi.fn() }));
vi.mock('../api/api', () => ({ plantingPlanAPI: { previewCropLayoutPlacement: previewMock, get: getMock } }));
vi.mock('../i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const plan = {
  id: 7, crop_name: 'Salat', updated_at: '2026-05-01T10:00:00Z',
  layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 2 },
} as unknown as PlantingPlan & { id: number };

describe('crop-layout draft history', () => {
  it('repairs a single row that lost both recommendations by editing only its plant spacing', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    const row = { ...plan, layout: { kind: 'rows' as const, procedural: true, angle_deg: 30,
      x_m: 1, y_m: 1, width_m: 0.3, length_m: 3 } };
    act(() => result.current.start(row, { widthM: 10, lengthM: 10 }, 1));
    expect(result.current.problem).toBe('fields:individualPlants.tools.positiveSpacing');
    act(() => result.current.change({ ...result.current.edit!.values, inRowSpacingM: 0.5 }));
    expect(result.current.problem).toBeNull();
    expect(cropLayoutRows(result.current.edit!)).toMatchObject({ rowCount: 1, plantCount: 6 });
  });

  it('keeps a chosen number of complete rows while spacing changes and rejects incompatible counts', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    const area = { ...plan, bed: 2, layout: { kind: 'area' as const, x_m: 0, y_m: 0, width_m: 0.75, length_m: 25 } };
    act(() => result.current.start(area, { widthM: 0.75, lengthM: 25 }, 1));
    const change = (values: Partial<NonNullable<typeof result.current.edit>['values']>) => {
      act(() => result.current.change({ ...result.current.edit!.values, ...values }));
    };
    change({ direction: 'along_length', rowSpacingM: 0.3, inRowSpacingM: 0.08 });
    expect(cropLayoutRows(result.current.edit!)).toMatchObject({ rowCount: 2, plantCount: 624 });
    change({ requestedRows: 1, inRowSpacingM: 0.1 });
    expect(cropLayoutRows(result.current.edit!)).toMatchObject({ rowCount: 1, plantCount: 250 });
    change({ inRowSpacingM: 0.05 });
    expect(cropLayoutFromEdit(result.current.edit!)?.plant_limit).toBe(500);
    change({ requestedRows: 3 });
    expect(result.current.problem).toBe('plantingPlans:placement.noFit');
    change({ requestedRows: null });
    expect(result.current.problem).toBeTruthy();
    change({ rowsDisabled: true });
    expect(result.current.problem).toBeNull();
    expect(cropLayoutFromEdit(result.current.edit!)).toEqual(area.layout);
  });

  it('keeps a procedural area as saved until the grower edits its spacing', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    const area = { ...plan, layout: { ...plan.layout!, procedural: true },
      layout_recommended_spacing: { in_row_m: 0.5, row_m: 0.5 } };
    act(() => { result.current.start(area, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 3 }); });
    expect(cropLayoutFromEdit(result.current.edit!)?.kind).toBe('area');
    act(() => { result.current.endTyping(); });
    act(() => { result.current.change({ ...result.current.edit!.values, inRowSpacingM: 0.25 }); });
    expect(cropLayoutFromEdit(result.current.edit!)).toMatchObject({ kind: 'rows', length_m: 3 });
    act(() => { result.current.undo(); });
    expect(cropLayoutFromEdit(result.current.edit!)).toMatchObject({ kind: 'area', length_m: 3 });
  });

  it.each([{ plantLimit: 3 }, { marginWidthM: 0 }, { marginLengthM: 0 }])(
    'honours row options on a procedural area with recommended spacing (%o)', options => {
      const { result } = renderHook(() => useCropLayoutEdit());
      const area = { ...plan, layout: { ...plan.layout!, procedural: true },
        layout_recommended_spacing: { in_row_m: 0.5, row_m: 0.5 } };
      act(() => { result.current.start(area, { widthM: 2, lengthM: 4 }, 1); });
      act(() => { result.current.change({ ...result.current.edit!.values, ...options }); });
      expect(result.current.problem).toBeNull();
      expect(cropLayoutFromEdit(result.current.edit!)?.kind).toBe('rows');
    },
  );

  it('requires spacing before saving a row option on a procedural area without recommendations', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
    const area = { ...plan, layout: { ...plan.layout!, procedural: true } };
    act(() => { result.current.start(area, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.change({ ...result.current.edit!.values, plantLimit: 3 }); });
    expect(result.current.problem).toBe('plantingPlans:placement.needsSpacing');
  });

  it('counts a whole gesture and each typed field as one step', () => {
    const { result } = renderHook(() => useCropLayoutEdit());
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
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(plan, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.beginGesture(); });
    act(() => { result.current.endGesture(); });
    expect(result.current.canUndo).toBe(false);
    act(() => { result.current.change({ xM: 0.4, yM: 0, widthM: 1, lengthM: 2 }); });
    act(() => { result.current.escape(); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.edit?.values.xM).toBe(0);
  });

  it('keeps a stale layout draft until the user loads the saved plan', async () => {
    previewMock.mockRejectedValueOnce(new AxiosError('conflict', undefined, undefined, undefined, {
      status: 409, statusText: 'Conflict', headers: {}, config: { headers: new AxiosHeaders() },
      data: { code: 'layout_preview_stale', conflict: { subject: 'crop_layout', actor: 'self' } },
    }));
    getMock.mockResolvedValueOnce({ data: { ...plan, updated_at: '2026-05-01T10:05:00Z',
      layout: { ...plan.layout, x_m: 0.2 } } });
    const onSaved = vi.fn();
    const { result } = renderHook(() => useCropLayoutEdit());
    act(() => { result.current.start(plan, { widthM: 2, lengthM: 4 }, 1); });
    act(() => { result.current.change({ xM: 0.4, yM: 0, widthM: 1, lengthM: 2 }); });
    await act(async () => { await result.current.save(onSaved); });
    expect(result.current.recovery).toBe('draft');
    expect(result.current.edit?.values.xM).toBe(0.4);
    expect(getMock).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    await act(async () => { await result.current.reloadConflict(); });
    expect(result.current.recovery).toBeNull();
    expect(result.current.edit?.values.xM).toBe(0.2);
  });
});
