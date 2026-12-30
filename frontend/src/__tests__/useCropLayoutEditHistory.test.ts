import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import type { PlantingPlan } from '../api/types';
import { withEnteredRowCount, withEnteredRowSpacing } from '../pages/cropLayoutRowCount';
import {
  cropLayoutFromEdit, cropLayoutPartSummaries, cropLayoutRows, showsPlanVersion, useCropLayoutEdit, type CropLayoutCreation, type CropLayoutValues,
} from '../pages/useCropLayoutEdit';

const { previewMock, saveMock, getMock, createMock } = vi.hoisted(() => ({
  previewMock: vi.fn(), saveMock: vi.fn(), getMock: vi.fn(), createMock: vi.fn(),
}));
vi.mock('../api/api', () => ({
  plantingPlanAPI: {
    previewCropLayoutPlacement: previewMock, saveCropLayoutPlacement: saveMock, get: getMock, create: createMock,
  },
}));
vi.mock('../i18n', () => {
  const translation = { t: (key: string) => key, i18n: { language: 'de' } };
  return { useTranslation: () => translation };
});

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

  it('rejects an invalid row count and leaves rows switched off as an area (#2662)', () => {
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
    change({ requestedRows: null });
    expect(result.current.problem).toBe('fields:individualPlants.tools.invalidOptions');
    change({ rowsDisabled: true });
    expect(result.current.problem).toBeNull();
    expect(cropLayoutFromEdit(result.current.edit!)).toEqual(area.layout);
  });

  describe('row spacing and row count, the value entered last stays fixed (#2662)', () => {
    const carrots = { ...plan, bed: 2, row_count: 7,
      layout: { kind: 'rows' as const, direction: 'along_length' as const, x_m: 0, y_m: 0, width_m: 1.93, length_m: 3.41 },
      layout_spacing: { in_row_m: 0.1, row_m: 0.25 } } as unknown as PlantingPlan & { id: number };
    const bed = { widthM: 4, lengthM: 4 };
    const open = (saved = carrots) => {
      const hook = renderHook(() => useCropLayoutEdit());
      act(() => hook.result.current.start(saved, bed, 1));
      const edit = () => hook.result.current.edit!;
      const change = (values: Partial<CropLayoutValues>, options?: { asEntered?: boolean }) => {
        act(() => hook.result.current.change({ ...edit().values, ...values }, options));
        act(() => hook.result.current.endTyping());
      };
      const enterCount = (count: number | null | 'invalid') => {
        act(() => hook.result.current.change(withEnteredRowCount(edit().values, count)));
        act(() => hook.result.current.endTyping());
      };
      const enterSpacing = (value: number | null) => {
        act(() => hook.result.current.change(withEnteredRowSpacing(edit().values, value)));
        act(() => hook.result.current.endTyping());
      };
      const resize = (widthM: number, lengthM = 3.41) => {
        act(() => { hook.result.current.beginGesture(); });
        act(() => hook.result.current.changeByGesture({ xM: 0, yM: 0, widthM, lengthM }));
        act(() => hook.result.current.endGesture());
      };
      const rows = () => cropLayoutRows(edit());
      return { hook, edit, change, enterCount, enterSpacing, resize, rows };
    };

    it('starts with the row spacing fixed and the count automatic', () => {
      const { edit, rows, resize } = open();
      expect(edit().values.requestedRows).toBeUndefined();
      expect(rows()).toMatchObject({ rowCount: 7, plantCount: 238 });
      resize(2.3);
      expect(edit().values.rowSpacingM).toBe(0.25);
      expect(rows()).toMatchObject({ rowCount: 9, plantCount: 306 });
    });

    it.each([
      [1.93, 3, 0.643, 102], [1.9, 3, 0.633, 102], [2.3, 3, 0.766, 102], [1.93, 8, 0.241, 272],
    ])('spreads the rows of a %s m wide pattern over its width: %s rows at %s m, %s plants', (width, count, spacing, plants) => {
      const { edit, rows, resize, enterCount, hook } = open();
      if (width !== 1.93) resize(width);
      enterCount(count);
      expect(edit().values.rowSpacingM).toBe(spacing);
      expect(edit().values).toMatchObject({ widthM: width, lengthM: 3.41 });
      expect(rows()).toMatchObject({ rowCount: count, plantCount: plants });
      expect(hook.result.current.problem).toBeNull();
      expect(cropLayoutFromEdit(edit())).toMatchObject({ plant_limit: plants, width_m: width });
    });

    it('computes the same spacing for every input of the count', () => {
      const typed = open();
      typed.enterCount(1);
      typed.enterCount(12);
      const pasted = open();
      pasted.enterCount(12);
      expect(typed.edit().values.rowSpacingM).toBe(pasted.edit().values.rowSpacingM);
      expect(typed.edit().values.rowSpacingM).toBe(0.16);
    });

    it('keeps the count while the pattern is resized, live during the gesture and by typing', () => {
      const { hook, edit, rows, enterCount, change } = open();
      enterCount(3);
      act(() => { hook.result.current.beginGesture(); });
      act(() => hook.result.current.changeByGesture({ xM: 0, yM: 0, widthM: 1.5, lengthM: 3.41 }));
      expect(edit().values.rowSpacingM).toBe(0.5);
      act(() => hook.result.current.changeByGesture({ xM: 0, yM: 0, widthM: 0.3, lengthM: 3.41 }));
      expect(edit().values.rowSpacingM).toBe(0.1);
      expect(rows()).toMatchObject({ rowCount: 3, plantCount: 102 });
      expect(hook.result.current.problem).toBeNull();
      act(() => hook.result.current.endGesture());
      change({ widthM: 1.2 });
      expect(edit().values.rowSpacingM).toBe(0.4);
      expect(rows()).toMatchObject({ rowCount: 3 });
    });

    it('turns the count automatic again when a row spacing is entered', () => {
      const { edit, rows, enterCount, enterSpacing, resize } = open();
      enterCount(3);
      enterSpacing(0.25);
      expect(edit().values).toMatchObject({ rowSpacingM: 0.25, requestedRows: undefined, plantLimit: undefined });
      expect(rows()).toMatchObject({ rowCount: 7, plantCount: 238 });
      resize(2.3);
      expect(rows()).toMatchObject({ rowCount: 9 });
    });

    it('keeps the in-row spacing change from changing the mode', () => {
      const { edit, rows, enterCount, change } = open();
      enterCount(3);
      change({ inRowSpacingM: 0.2 });
      expect(edit().values).toMatchObject({ requestedRows: 3, rowSpacingM: 0.643 });
      expect(rows()).toMatchObject({ rowCount: 3, plantCount: 51 });
    });

    it('treats an emptied count as automatic, not as an error', () => {
      const { hook, edit, rows, enterCount, resize } = open();
      enterCount(3);
      enterCount(null);
      expect(edit().values.requestedRows).toBeUndefined();
      expect(edit().values.plantLimit).toBeUndefined();
      expect(hook.result.current.problem).toBeNull();
      expect(rows()).toMatchObject({ rowCount: 3 });
      resize(2.3);
      expect(rows()).toMatchObject({ rowCount: 3 });
      expect(edit().values.rowSpacingM).toBe(0.643);
    });

    it('marks an entry that is not a whole row count as invalid', () => {
      const { hook, enterCount } = open();
      enterCount('invalid');
      expect(hook.result.current.problem).toBe('fields:individualPlants.tools.invalidOptions');
      enterCount(0);
      expect(hook.result.current.problem).toBe('fields:individualPlants.tools.invalidOptions');
    });

    it('names an unplaceable count instead of claiming that no row fits', () => {
      const { hook, edit, enterCount } = open();
      enterCount(3000);
      expect(hook.result.current.problem).toBe('fields:graphical.cropLayout.rowCountDoesNotFit');
      expect(edit().values.rowSpacingM).toBe(0.25);
    });

    it('keeps the outer rows at an entered edge margin', () => {
      const { edit, rows, enterCount, change } = open();
      change({ marginM: 0.1 });
      enterCount(3);
      expect(edit().values.rowSpacingM).toBe(0.865);
      expect(rows()).toMatchObject({ rowCount: 3 });
      change({ marginM: 0 });
      expect(edit().values.rowSpacingM).toBe(0.965);
    });

    it('centres a single row and leaves its spacing unchanged', () => {
      const { hook, edit, rows, enterCount, resize } = open();
      enterCount(1);
      expect(edit().values.rowSpacingM).toBe(0.25);
      expect(rows()).toMatchObject({ rowCount: 1, plantCount: 34 });
      resize(1);
      expect(edit().values.rowSpacingM).toBe(0.25);
      expect(rows()).toMatchObject({ rowCount: 1 });
      expect(hook.result.current.problem).toBeNull();
    });

    it('spreads the rows across the other side when the direction changes', () => {
      const { hook, edit, rows, enterCount } = open();
      enterCount(3);
      act(() => hook.result.current.changeDirection('across_width'));
      expect(edit().values).toMatchObject({ direction: 'across_width', rowSpacingM: 1.136 });
      expect(rows()).toMatchObject({ rowCount: 3, plantsPerRow: 19 });
      act(() => hook.result.current.changeDirection('along_length'));
      expect(edit().values.rowSpacingM).toBe(0.643);
    });

    it('undoes and redoes count, spacing and size as one step', () => {
      const { hook, edit, enterCount, resize } = open();
      enterCount(3);
      resize(1.9);
      expect(edit().history?.past).toHaveLength(2);
      act(() => hook.result.current.undo());
      expect(edit().values).toMatchObject({ widthM: 1.93, requestedRows: 3, rowSpacingM: 0.643 });
      act(() => hook.result.current.undo());
      expect(edit().values).toMatchObject({ rowSpacingM: 0.25 });
      expect(edit().values.requestedRows).toBeUndefined();
      act(() => hook.result.current.redo());
      act(() => hook.result.current.redo());
      expect(edit().values).toMatchObject({ widthM: 1.9, requestedRows: 3, rowSpacingM: 0.633 });
    });

    it('applies reused row settings unchanged and keeps their count fixed afterwards', () => {
      const { edit, rows, change, resize } = open();
      change({ rowSpacingM: 0.25, requestedRows: 3, plantLimit: undefined }, { asEntered: true });
      expect(edit().values).toMatchObject({ rowSpacingM: 0.25, requestedRows: 3 });
      expect(rows()).toMatchObject({ rowCount: 3, plantCount: 102 });
      resize(1.9);
      expect(edit().values.rowSpacingM).toBe(0.633);
    });

    describe('a saved pattern with a fixed count', () => {
      const saved = { ...carrots, row_count: 3,
        layout: { ...carrots.layout!, plant_limit: 102 } } as unknown as PlantingPlan & { id: number };

      it('keeps its centred rows when opened or moved and spreads them once its size is edited', () => {
        const { hook, edit, rows, resize } = open(saved);
        expect(edit().values).toMatchObject({ requestedRows: 3, rowSpacingM: 0.25 });
        expect(rows()).toMatchObject({ rowCount: 3, plantCount: 102 });
        act(() => { hook.result.current.beginGesture('move'); });
        act(() => hook.result.current.changeByGesture({ xM: 0.4, yM: 0.2, widthM: 1.93, lengthM: 3.41 }));
        act(() => hook.result.current.endGesture());
        expect(edit().values).toMatchObject({ xM: 0.4, requestedRows: 3, rowSpacingM: 0.25 });
        resize(1.9);
        expect(edit().values).toMatchObject({ requestedRows: 3, rowSpacingM: 0.633 });
      });

      it('does not spread an unchanged value again', () => {
        const { edit, change } = open(saved);
        change({ inRowSpacingM: 0.2 });
        expect(edit().values.rowSpacingM).toBe(0.25);
      });
    });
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

  describe('editing an automatic arrangement directly (#2671)', () => {
    const allocation = (area: string, plants: number) => ({ area_sqm: area, row_count: null, row_metres: null, plants });
    const unplaced = { ...plan, bed: 2, layout_spacing: undefined };
    const previewed = { data: {
      before: allocation('2.00', 80), after: allocation('3.00', 120), expected_updated_at: plan.updated_at,
      confirmation_token: 'signed', recorded_work: null,
    } };
    const placed = { ...plan, updated_at: '2026-05-01T10:05:00Z', undo_batch_id: 9,
      layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 3 } };
    const automatic = () => {
      previewMock.mockReset();
      saveMock.mockReset();
      getMock.mockReset();
      const hook = renderHook(() => useCropLayoutEdit());
      act(() => { hook.result.current.startDirect(unplaced, { widthM: 2, lengthM: 4 }, 1, undefined, false, true); });
      return hook;
    };
    const resize = (result: ReturnType<typeof automatic>['result'], onSaved: () => void) => {
      act(() => { expect(result.current.beginGesture('resize')).toBe(true); });
      act(() => { result.current.changeByGesture({ xM: 0, yM: 0, widthM: 1, lengthM: 3 }); });
      act(() => { result.current.endGesture(onSaved); });
    };

    it('is selected without writing, as a direct edit marked automatic', () => {
      const { result } = automatic();
      expect(result.current.edit).toMatchObject({ direct: true, proposed: true, plan: { id: 7 } });
      expect(result.current.canUndo).toBe(false);
      expect(previewMock).not.toHaveBeenCalled();
      expect(saveMock).not.toHaveBeenCalled();
    });

    it('saves its first finished change once on the same plan and is no longer automatic', async () => {
      const { result } = automatic();
      previewMock.mockResolvedValueOnce(previewed);
      saveMock.mockResolvedValueOnce({ data: placed });
      const onSaved = vi.fn();
      resize(result, onSaved);
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(previewMock).toHaveBeenCalledTimes(1);
      expect(saveMock).toHaveBeenCalledTimes(1);
      expect(saveMock).toHaveBeenCalledWith(7, expect.objectContaining({ length_m: 3 }), plan.updated_at,
        allocation('3.00', 120), {}, 'signed', undefined);
      expect(result.current.edit).toMatchObject({ direct: true, proposed: false, plan: { id: 7, updated_at: placed.updated_at } });
    });

    it('keeps the arrangement and the automatic mark when its first change is rejected', async () => {
      const { result } = automatic();
      previewMock.mockRejectedValueOnce(new AxiosError('bad', '400', undefined, undefined, {
        status: 400, statusText: 'Bad Request', headers: {}, config: { headers: new AxiosHeaders() }, data: {},
      }));
      // The server still has no layout for the plan.
      getMock.mockResolvedValueOnce({ data: { ...unplaced, layout: null } });
      const onSaved = vi.fn();
      resize(result, onSaved);
      await waitFor(() => expect(getMock).toHaveBeenCalled());
      await waitFor(() => expect(result.current.saving).toBe(false));
      expect(result.current.edit).toMatchObject({ direct: true, proposed: true, values: { lengthM: 2 } });
      expect(saveMock).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    });

    it('does not save an invalid value, so the planting stays automatically arranged', () => {
      const { result } = automatic();
      act(() => { result.current.change({ ...result.current.edit!.values, xM: 1.5 }); });
      expect(result.current.problem).toBe('fields:graphical.cropLayout.outside');
      act(() => { result.current.commit(vi.fn()); });
      expect(previewMock).not.toHaveBeenCalled();
      expect(result.current.edit?.proposed).toBe(true);
    });

    it('is shown again only for a newer plan version or another arrangement', () => {
      const { result } = automatic();
      const edit = result.current.edit!;
      expect(showsPlanVersion(edit, unplaced, true)).toBe(true);
      expect(showsPlanVersion(edit, { ...unplaced, updated_at: '2026-05-01T10:00:01Z' }, true)).toBe(false);
      expect(showsPlanVersion(edit, { ...unplaced, updated_at: '2026-04-30T10:00:00Z' }, false)).toBe(true);
      // The same plan version that is no longer arranged automatically, or arranged elsewhere, starts the edit again.
      expect(showsPlanVersion(edit, unplaced, false)).toBe(false);
      expect(showsPlanVersion(edit, { ...unplaced, layout: { ...unplaced.layout, y_m: 1 } } as PlantingPlan, true)).toBe(false);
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

  describe('drawn layout Undo and Redo (#2771)', () => {
    const notFound = () => new AxiosError('not found', '404', undefined, undefined, {
      status: 404, statusText: 'Not Found', headers: {}, config: { headers: new AxiosHeaders() }, data: {},
    });
    const row = (x: number, length: number) => ({
      kind: 'rows' as const, procedural: true, angle_deg: 0, direction: 'along_length' as const,
      x_m: x, y_m: 0, width_m: 0.25, length_m: length,
    });
    const areaLayout = () => ({
      kind: 'rows' as const, procedural: true, direction: 'along_length' as const,
      x_m: 0.2, y_m: 0.2, width_m: 1, length_m: 2,
    });
    const makeCreation = (bedId: number, layout = row(0.5, 2), name = 'Bohne') => ({
      input: { crop: 3, planting_date: '2026-05-01', cultivation_type: 'direct_sowing', notes: '', bed: bedId, placement_mode: 'area' },
      layout, name, bed: { widthM: 3, lengthM: 5 },
      spacing: { in_row_m: 0.25, row_m: 0.25 }, recommendedSpacing: { in_row_m: 0.25, row_m: 0.25 },
    }) as unknown as CropLayoutCreation;
    const savedPlan = (id: number, bedId: number, layout = row(0.5, 2), version = 1, cropName = 'Bohne') => ({
      id, bed: bedId, crop: 3, crop_name: cropName, updated_at: `2026-05-01T10:00:0${version}Z`,
      layout, layout_spacing: { in_row_m: 0.25, row_m: 0.25 }, layout_recommended_spacing: { in_row_m: 0.25, row_m: 0.25 },
    }) as unknown as PlantingPlan & { id: number };

    it.each([
      ['Row', row(0.5, 2)],
      ['Area', areaLayout()],
    ])('reopens the %s drawing edit with crop name when Redo restores the undone plan', async (_label, layout) => {
      createMock.mockReset();
      getMock.mockReset();
      const created = savedPlan(55, 2, layout, 1, 'Bohne');
      createMock.mockResolvedValueOnce({ data: created });
      const handlers = { onCreated: vi.fn(), onSaved: vi.fn(), onRejected: vi.fn() };
      const { result } = renderHook(() => useCropLayoutEdit());

      act(() => {
        result.current.draw({
          areaKey: 'bed:2', locationId: 1, layout, creation: makeCreation(2, layout, 'Bohne'),
        }, handlers);
      });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(55));
      expect(result.current.edit?.drawing?.areaKey).toBe('bed:2');
      expect(result.current.edit?.name).toBe('Bohne');

      // Undo removes the plan (404): drawing edit closes so Add plants / Cancel shows.
      getMock.mockRejectedValueOnce(notFound());
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'undo'); });
      expect(result.current.edit).toBeNull();

      // Redo restores the plan (200): drawing edit reopens with crop name and Done.
      getMock.mockResolvedValueOnce({ data: created });
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'redo'); });
      expect(result.current.edit).toMatchObject({
        plan: { id: 55 }, name: 'Bohne', drawing: { areaKey: 'bed:2' },
      });

      // Undoing again returns to Cancel; redoing again restores Bohne.
      getMock.mockRejectedValueOnce(notFound());
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'undo'); });
      expect(result.current.edit).toBeNull();
      getMock.mockResolvedValueOnce({ data: created });
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'redo'); });
      expect(result.current.edit).toMatchObject({ plan: { id: 55 }, name: 'Bohne', drawing: { areaKey: 'bed:2' } });
    });

    it('falls back to another still-saved session area on Undo and restores both areas on Redo', async () => {
      createMock.mockReset();
      getMock.mockReset();
      const plan1 = savedPlan(55, 2, row(0.5, 2), 1, 'Bohne');
      const plan2 = savedPlan(56, 3, row(0.5, 2), 1, 'Bohne');
      const stored = new Map<number, PlantingPlan & { id: number }>();
      createMock.mockImplementationOnce(() => { stored.set(55, plan1); return Promise.resolve({ data: plan1 }); })
        .mockImplementationOnce(() => { stored.set(56, plan2); return Promise.resolve({ data: plan2 }); });
      getMock.mockImplementation((id: number) => {
        const found = stored.get(id);
        return found ? Promise.resolve({ data: found }) : Promise.reject(notFound());
      });
      const handlers = { onCreated: vi.fn(), onSaved: vi.fn(), onRejected: vi.fn() };
      const { result } = renderHook(() => useCropLayoutEdit());

      act(() => {
        result.current.draw({ areaKey: 'bed:2', locationId: 1, layout: row(0.5, 2), creation: makeCreation(2) }, handlers);
      });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(55));

      act(() => {
        result.current.draw({ areaKey: 'bed:3', locationId: 1, layout: row(0.5, 2), creation: makeCreation(3) }, handlers);
      });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(56));

      // Undo second bed: falls back to first bed (still saved -> header stays Done).
      stored.delete(56);
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'undo'); });
      expect(result.current.edit).toMatchObject({ plan: { id: 55 }, drawing: { areaKey: 'bed:2' } });

      // Undo first bed: nothing saved left -> closes to Cancel.
      stored.delete(55);
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'undo'); });
      expect(result.current.edit).toBeNull();

      // Redo first bed, then second bed.
      stored.set(55, plan1);
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'redo'); });
      expect(result.current.edit).toMatchObject({ plan: { id: 55 }, drawing: { areaKey: 'bed:2' } });

      stored.set(56, plan2);
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'redo'); });
      expect(result.current.edit).toMatchObject({ plan: { id: 56 }, drawing: { areaKey: 'bed:3' } });
    });

    it('clears undone-drawing tracking when endDrawing is called so unrelated Redo does not reopen it', async () => {
      createMock.mockReset();
      getMock.mockReset();
      const created = savedPlan(55, 2, row(0.5, 2), 1, 'Bohne');
      createMock.mockResolvedValueOnce({ data: created });
      const handlers = { onCreated: vi.fn(), onSaved: vi.fn(), onRejected: vi.fn() };
      const { result } = renderHook(() => useCropLayoutEdit());

      act(() => {
        result.current.draw({ areaKey: 'bed:2', locationId: 1, layout: row(0.5, 2), creation: makeCreation(2) }, handlers);
      });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(55));

      getMock.mockRejectedValueOnce(notFound());
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'undo'); });
      expect(result.current.edit).toBeNull();

      // Ending the session (cancel or switching tools) clears undoneDrawings.
      act(() => { result.current.endDrawing(); });
      getMock.mockResolvedValueOnce({ data: created });
      await act(async () => { await result.current.refreshSaved(undefined, undefined, 'redo'); });
      expect(result.current.edit).toBeNull();
      expect(getMock).toHaveBeenCalledTimes(1);
    });

    it('reuses the same request_id when retrying a timed-out first drawn layout and marks 403/404 as non-retryable (#2777)', async () => {
      createMock.mockReset();
      const timeoutErr = new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED');
      const created = savedPlan(77, 2, row(0.5, 2), 1, 'Bohne');
      createMock.mockRejectedValueOnce(timeoutErr).mockResolvedValueOnce({ data: created });
      const handlers = { onCreated: vi.fn(), onSaved: vi.fn(), onRejected: vi.fn() };
      const { result } = renderHook(() => useCropLayoutEdit());

      act(() => {
        result.current.draw({ areaKey: 'bed:2', locationId: 1, layout: row(0.5, 2), creation: makeCreation(2) }, handlers);
      });
      await waitFor(() => expect(result.current.error).toContain('fields:graphical.cropLayout.saveUnconfirmed'));
      expect(result.current.errorRetryable).toBe(true);
      const firstRequestId = createMock.mock.calls[0][0].request_id;
      expect(firstRequestId).toMatch(/^[0-9a-f-]{36}$/i);

      await act(async () => { await result.current.retryDrawn(); });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(77));
      expect(createMock).toHaveBeenCalledTimes(2);
      expect(createMock.mock.calls[1][0].request_id).toBe(firstRequestId);

      // Non-retryable 403 on a new drawn area sets errorRetryable = false.
      const forbidden = new AxiosError('forbidden', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 403, statusText: 'Forbidden', headers: {}, config: { headers: new AxiosHeaders() },
        data: { detail: 'You do not have permission to perform this action.' },
      });
      createMock.mockRejectedValueOnce(forbidden);
      act(() => {
        result.current.draw({ areaKey: 'bed:3', locationId: 1, layout: row(0.5, 2), creation: makeCreation(3) }, handlers);
      });
      await waitFor(() => expect(result.current.error).toContain('fields:graphical.cropLayout.saveError'));
      expect(result.current.errorRetryable).toBe(false);
    });

    it('renews the request_id when a retry after an edit is rejected as a changed request, so the next retry saves (#2777)', async () => {
      createMock.mockReset();
      const timeoutErr = new AxiosError('timeout of 10000ms exceeded', 'ECONNABORTED');
      const changed = new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 409, statusText: 'Conflict', headers: {}, config: { headers: new AxiosHeaders() },
        data: { code: 'layout_request_changed', detail: 'The request id was used with different data.' },
      });
      const created = savedPlan(78, 2, row(0.5, 2), 1, 'Bohne');
      createMock.mockRejectedValueOnce(timeoutErr).mockRejectedValueOnce(changed).mockResolvedValueOnce({ data: created });
      const handlers = { onCreated: vi.fn(), onSaved: vi.fn(), onRejected: vi.fn() };
      const { result } = renderHook(() => useCropLayoutEdit());

      act(() => {
        result.current.draw({ areaKey: 'bed:2', locationId: 1, layout: row(0.5, 2), creation: makeCreation(2) }, handlers);
      });
      await waitFor(() => expect(result.current.errorRetryable).toBe(true));
      const firstRequestId = createMock.mock.calls[0][0].request_id;

      act(() => result.current.change({ ...result.current.edit!.values, xM: 0.6 }));
      act(() => result.current.endTyping());
      await act(async () => { await result.current.retryDrawn(); });
      await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));
      expect(createMock.mock.calls[1][0].request_id).toBe(firstRequestId);
      expect(result.current.errorRetryable).toBe(true);

      await act(async () => { await result.current.retryDrawn(); });
      await waitFor(() => expect(result.current.edit?.plan.id).toBe(78));
      expect(createMock).toHaveBeenCalledTimes(3);
      expect(createMock.mock.calls[2][0].request_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(createMock.mock.calls[2][0].request_id).not.toBe(firstRequestId);
    });
  });
});

