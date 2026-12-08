import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { PlantingPlan } from '../api/types';
import {
  cropLayoutFromEdit, cropLayoutPartSummaries, cropLayoutRows, useCropLayoutEdit, type CropLayoutCreation,
} from '../pages/useCropLayoutEdit';

const { previewMock, saveMock, getMock } = vi.hoisted(() => ({ previewMock: vi.fn(), saveMock: vi.fn(), getMock: vi.fn() }));
vi.mock('../api/api', () => ({
  plantingPlanAPI: { previewCropLayoutPlacement: previewMock, saveCropLayoutPlacement: saveMock, get: getMock },
}));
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

  describe('saving a changed allocation (#2348)', () => {
    const allocation = (area: string, plants: number) => ({ area_sqm: area, row_count: null, row_metres: null, plants });
    const preview = (recorded: boolean) => ({ data: {
      before: allocation('2.00', 80), after: allocation('3.00', 120), expected_updated_at: plan.updated_at,
      confirmation_token: 'signed', recorded_work: recorded
        ? { events: { count: 1, items: [{ kind: 'sowing', date: '2026-04-01', year: null }] },
          harvests: { count: 0, items: [] }, losses: { count: 0, items: [] } } : null,
    } });
    const resized = async (recorded: boolean) => {
      previewMock.mockResolvedValueOnce(preview(recorded));
      saveMock.mockResolvedValue({ data: { ...plan, updated_at: '2026-05-01T10:05:00Z', undo_batch_id: 4 } });
      const onSaved = vi.fn();
      const hook = renderHook(() => useCropLayoutEdit());
      act(() => { hook.result.current.start(plan, { widthM: 2, lengthM: 4 }, 1); });
      act(() => { hook.result.current.change({ xM: 0, yM: 0, widthM: 1, lengthM: 3 }); });
      await act(async () => { await hook.result.current.save(onSaved); });
      return { ...hook, onSaved };
    };

    it('saves an ordinary change with the previewed values and no second confirmation', async () => {
      saveMock.mockClear();
      const { result, onSaved } = await resized(false);
      expect(result.current.confirmation).toBeNull();
      expect(saveMock).toHaveBeenCalledWith(7, expect.objectContaining({ length_m: 3 }), plan.updated_at,
        allocation('3.00', 120), {}, 'signed', undefined);
      expect(onSaved).toHaveBeenCalledWith(4, 'fields:graphical.cropLayout.saved', false, false);
      expect(result.current.edit).toBeNull();
    });

    it('still asks for a decision before correcting a plan with recorded work', async () => {
      saveMock.mockClear();
      const { result, onSaved } = await resized(true);
      expect(result.current.confirmation?.recorded_work?.events.count).toBe(1);
      expect(saveMock).not.toHaveBeenCalled();
      await act(async () => { await result.current.save(onSaved, true); });
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  describe('editing a selected saved layout directly (#2349)', () => {
    const allocation = (area: string, plants: number) => ({ area_sqm: area, row_count: null, row_metres: null, plants });
    const previewed = (recorded = false) => ({ data: {
      before: allocation('2.00', 80), after: allocation('3.00', 120), expected_updated_at: plan.updated_at,
      confirmation_token: 'signed', recorded_work: recorded
        ? { events: { count: 1, items: [{ kind: 'sowing', date: '2026-04-01', year: null }] },
          harvests: { count: 0, items: [] }, losses: { count: 0, items: [] } } : null,
    } });
    const saved = { ...plan, updated_at: '2026-05-01T10:05:00Z', undo_batch_id: 9,
      layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 3 } };
    const direct = () => {
      previewMock.mockReset();
      saveMock.mockReset();
      getMock.mockReset();
      const hook = renderHook(() => useCropLayoutEdit());
      act(() => { hook.result.current.startDirect(plan, { widthM: 2, lengthM: 4 }, 1); });
      return hook;
    };
    const resize = (result: ReturnType<typeof direct>['result'], onSaved: () => void) => {
      act(() => { expect(result.current.beginGesture('resize')).toBe(true); });
      act(() => { result.current.changeByGesture({ xM: 0, yM: 0, widthM: 1, lengthM: 3 }); });
      act(() => { result.current.endGesture(onSaved); });
    };

    it('writes nothing when selected and saves a finished resize once, staying selected without draft steps', async () => {
      const { result } = direct();
      expect(result.current.edit).toMatchObject({ direct: true, focusInputs: false });
      expect(previewMock).not.toHaveBeenCalled();
      previewMock.mockResolvedValueOnce(previewed());
      saveMock.mockResolvedValueOnce({ data: saved });
      const onSaved = vi.fn();
      resize(result, onSaved);
      await waitFor(() => expect(onSaved).toHaveBeenCalled());
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(saveMock).toHaveBeenCalledWith(7, expect.objectContaining({ length_m: 3 }), plan.updated_at,
        allocation('3.00', 120), {}, 'signed', undefined);
      expect(onSaved).toHaveBeenCalledWith(9, 'fields:graphical.cropLayout.saved', true, false);
      expect(result.current.edit).toMatchObject({ direct: true, plan: { updated_at: saved.updated_at } });
      expect(result.current.edit?.values.lengthM).toBe(3);
      expect(result.current.canUndo).toBe(false);
    });

    it('saves typed values once when they are confirmed and restores them with Escape before that', async () => {
      const { result } = direct();
      const onSaved = vi.fn();
      act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 3 }); });
      act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 2.5 }); });
      expect(previewMock).not.toHaveBeenCalled();
      act(() => { result.current.escape(); });
      expect(result.current.edit).toMatchObject({ direct: true, values: { lengthM: 2 } });
      act(() => { result.current.commit(onSaved); });
      expect(previewMock).not.toHaveBeenCalled();
      previewMock.mockResolvedValueOnce(previewed());
      saveMock.mockResolvedValueOnce({ data: saved });
      act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 3 }); });
      await act(async () => { result.current.commit(onSaved); });
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(previewMock).toHaveBeenCalledTimes(1);
      expect(result.current.edit?.direct).toBe(true);
    });

    it('saves a value confirmed during a running save after it, on the newer version', async () => {
      const { result } = direct();
      const onSaved = vi.fn();
      let finishFirst: (value: { data: typeof saved }) => void = () => undefined;
      previewMock.mockResolvedValue(previewed());
      saveMock.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }));
      resize(result, onSaved);
      await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
      act(() => { result.current.change({ ...result.current.edit!.values, widthM: 0.8 }); });
      act(() => { result.current.commit(onSaved); });
      expect(saveMock).toHaveBeenCalledTimes(1);
      saveMock.mockResolvedValueOnce({ data: { ...saved, updated_at: '2026-05-01T10:06:00Z', undo_batch_id: 10,
        layout: { ...saved.layout, width_m: 0.8 } } });
      await act(async () => { finishFirst({ data: saved }); });
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(2));
      expect(previewMock).toHaveBeenLastCalledWith(7, expect.objectContaining({ width_m: 0.8, length_m: 3 }),
        saved.updated_at, {}, undefined);
      expect(saveMock).toHaveBeenCalledTimes(2);
      expect(result.current.edit).toMatchObject({ direct: true, values: { widthM: 0.8, lengthM: 3 } });
    });

    it('does not save an invalid result and restores the saved values when the grower declines recorded work', async () => {
      const { result } = direct();
      const onSaved = vi.fn();
      act(() => { result.current.beginGesture('resize'); });
      act(() => { result.current.changeByGesture({ xM: 1.5, yM: 0, widthM: 1, lengthM: 2 }); });
      act(() => { result.current.endGesture(onSaved); });
      expect(result.current.problem).toBe('fields:graphical.cropLayout.outside');
      expect(previewMock).not.toHaveBeenCalled();
      act(() => { result.current.escape(); });
      previewMock.mockResolvedValueOnce(previewed(true));
      resize(result, onSaved);
      await waitFor(() => expect(result.current.confirmation).not.toBeNull());
      expect(saveMock).not.toHaveBeenCalled();
      // Leaving the fields for the decision sends the same values only once.
      act(() => { result.current.commit(onSaved); });
      expect(previewMock).toHaveBeenCalledTimes(1);
      act(() => { result.current.dismissConfirmation(); });
      expect(result.current.edit).toMatchObject({ direct: true, values: { lengthM: 2 } });
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('recovers the saved values and the newest version after a rejected edit', async () => {
      const { result } = direct();
      const onSaved = vi.fn();
      previewMock.mockRejectedValueOnce(new AxiosError('conflict', '409', undefined, undefined, {
        status: 409, statusText: 'Conflict', headers: {}, config: { headers: new AxiosHeaders() },
        data: { code: 'layout_preview_stale', conflict: { subject: 'crop_layout', actor: 'other' } },
      }));
      getMock.mockResolvedValueOnce({ data: { ...plan, updated_at: '2026-05-01T10:07:00Z' } });
      resize(result, onSaved);
      await waitFor(() => expect(getMock).toHaveBeenCalled());
      await waitFor(() => expect(result.current.saving).toBe(false));
      expect(result.current.edit).toMatchObject({ direct: true, values: { lengthM: 2 },
        plan: { updated_at: '2026-05-01T10:07:00Z' } });
      expect(result.current.recovery).toBe('move');
      expect(saveMock).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('keeps a value typed while the saved version reloads after a failed save, and saves it next', async () => {
      const { result } = direct();
      const onSaved = vi.fn();
      previewMock.mockRejectedValueOnce(new AxiosError('bad', '400', undefined, undefined, {
        status: 400, statusText: 'Bad Request', headers: {}, config: { headers: new AxiosHeaders() }, data: {},
      }));
      let finishReload: (value: { data: typeof plan }) => void = () => undefined;
      getMock.mockReturnValueOnce(new Promise(resolve => { finishReload = resolve; }));
      resize(result, onSaved);
      await waitFor(() => expect(getMock).toHaveBeenCalled());
      expect(result.current.edit).toMatchObject({ values: { lengthM: 2 } });
      act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 2.5 }); });
      act(() => { result.current.commit(onSaved); });
      previewMock.mockResolvedValueOnce(previewed());
      saveMock.mockResolvedValueOnce({ data: { ...saved, layout: { ...saved.layout, length_m: 2.5 } } });
      await act(async () => { finishReload({ data: plan }); });
      await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
      expect(previewMock).toHaveBeenLastCalledWith(7, expect.objectContaining({ length_m: 2.5 }), plan.updated_at, {}, undefined);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    });
  });

  describe('layouts drawn in one session (#2299)', () => {
    const row = (x: number, length: number) => ({
      kind: 'rows' as const, procedural: true, angle_deg: 0, direction: 'along_length' as const,
      x_m: x, y_m: 0, width_m: 0.25, length_m: length,
    });
    const creation = {
      input: { crop: 3, planting_date: '2026-05-01', cultivation_type: 'direct_sowing', notes: '', bed: 2, placement_mode: 'area' },
      layout: row(0.5, 2), name: 'Rote Bete', bed: { widthM: 3, lengthM: 5 },
      spacing: { in_row_m: 0.25, row_m: 0.25 }, recommendedSpacing: { in_row_m: 0.25, row_m: 0.25 },
    } as unknown as CropLayoutCreation;

    it('keeps each drawn row editable and saves them as one plan with exact totals', () => {
      const { result } = renderHook(() => useCropLayoutEdit());
      act(() => { result.current.startCreation(creation, 1); });
      act(() => { result.current.addPart(row(1, 3)); });
      act(() => { result.current.addPart(row(1.5, 1)); });
      expect(result.current.edit?.activePart).toBe(2);
      expect(cropLayoutPartSummaries(result.current.edit!)).toMatchObject({ rowCount: 3, plantCount: 24 });
      expect(cropLayoutFromEdit(result.current.edit!)).toMatchObject({
        kind: 'rows', procedural: true, x_m: 0.5, y_m: 0, width_m: 1.25, length_m: 3,
        parts: [{ x_m: 0.5, length_m: 2 }, { x_m: 1, length_m: 3 }, { x_m: 1.5, length_m: 1 }],
      });
      expect(cropLayoutFromEdit(result.current.edit!)?.parts?.[0]).not.toHaveProperty('procedural');

      act(() => { result.current.selectPart(1); });
      act(() => { result.current.change({ ...result.current.edit!.values, lengthM: 2.5 }); });
      act(() => { result.current.endTyping(); });
      expect(cropLayoutPartSummaries(result.current.edit!).plantCount).toBe(22);
      act(() => { result.current.removePart(2); });
      expect(cropLayoutFromEdit(result.current.edit!)?.parts).toHaveLength(2);
      expect(result.current.edit?.history?.past).toHaveLength(4);
      act(() => { result.current.undo(); });
      expect(cropLayoutFromEdit(result.current.edit!)?.parts).toHaveLength(3);
      expect(result.current.edit?.values.lengthM).toBe(2.5);
      // Escape never discards drawn layouts; Cancel does.
      act(() => { result.current.escape(); });
      expect(cropLayoutFromEdit(result.current.edit!)?.parts).toHaveLength(3);
      expect(result.current.problem).toBeNull();

      act(() => { result.current.addPart(row(0.6, 1)); });
      expect(result.current.problem).toBe('fields:graphical.cropLayout.parts.overlap');
      act(() => { result.current.undo(); });
      expect(result.current.problem).toBeNull();
      act(() => { result.current.close(); });
      expect(result.current.edit).toBeNull();
    });

    it('opens a saved plan with separately selectable layouts and resets them on Escape', () => {
      const { result } = renderHook(() => useCropLayoutEdit());
      const saved = { ...plan, bed: 2, layout_spacing: { in_row_m: 0.25, row_m: 0.25 }, layout: {
        kind: 'rows' as const, procedural: true, direction: 'along_length' as const, x_m: 0.5, y_m: 0, width_m: 1, length_m: 3,
        plant_limit: 20, parts: [row(0.5, 2), row(1.25, 3)].map(part => ({ ...part, procedural: undefined })),
      } };
      act(() => { result.current.start(saved, { widthM: 3, lengthM: 5 }, 1, false, false, undefined, undefined, false, 1); });
      expect(result.current.edit).toMatchObject({ activePart: 1, values: { xM: 1.25, lengthM: 3 } });
      expect(cropLayoutPartSummaries(result.current.edit!)).toMatchObject({ rowCount: 2, plantCount: 20 });
      act(() => { result.current.change({ ...result.current.edit!.values, xM: 2 }); });
      expect(cropLayoutFromEdit(result.current.edit!)).toMatchObject({ x_m: 0.5, width_m: 1.75 });
      act(() => { result.current.escape(); });
      expect(result.current.edit).toMatchObject({ activePart: 1, values: { xM: 1.25 } });
      expect(result.current.canUndo).toBe(false);
      act(() => { result.current.escape(); });
      expect(result.current.edit).toBeNull();
    });
  });
});
