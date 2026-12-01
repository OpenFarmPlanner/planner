import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { useCommittedGraphicUndo } from '../pages/useCommittedGraphicUndo';

const api = vi.hoisted(() => ({ revertBatch: vi.fn() }));
vi.mock('../api/api', () => ({ cropAPI: api }));

const conflict = (code = 'geometry_undo_later_versions') => new AxiosError('conflict', '409', undefined, undefined, {
  status: 409, statusText: 'Conflict', data: { code }, headers: {},
  config: { headers: new AxiosHeaders() },
});

describe('useCommittedGraphicUndo', () => {
  beforeEach(() => { vi.resetAllMocks(); api.revertBatch.mockResolvedValue({ data: {} }); });

  it('undoes the newest saved batch once and never twice', async () => {
    const { result } = renderHook(() => useCommittedGraphicUndo(true));
    act(() => { result.current.record(1); result.current.record(2); });
    let outcome;
    await act(async () => { outcome = await result.current.undoLast(); });
    expect(outcome).toBe('undone');
    expect(api.revertBatch).toHaveBeenCalledWith(2);
    await act(async () => { outcome = await result.current.revert(2); });
    expect(outcome).toBe('alreadyUndone');
    expect(api.revertBatch).toHaveBeenCalledTimes(1);
    await act(async () => { outcome = await result.current.undoLast(); });
    expect(api.revertBatch).toHaveBeenLastCalledWith(1);
  });

  it('stops at a conflict instead of undoing older steps out of order', async () => {
    api.revertBatch.mockRejectedValueOnce(conflict());
    const { result } = renderHook(() => useCommittedGraphicUndo(true));
    act(() => { result.current.record(1); result.current.record(2); });
    let outcome;
    await act(async () => { outcome = await result.current.undoLast(); });
    expect(outcome).toBe('conflict');
    expect(result.current.canUndo).toBe(false);
  });

  it('keeps the inverse available when undo or redo is blocked by a lock', async () => {
    api.revertBatch.mockRejectedValueOnce(conflict('graphic_position_locked'))
      .mockResolvedValueOnce({ data: { batch_id: 12 } })
      .mockRejectedValueOnce(conflict('graphic_position_locked'))
      .mockResolvedValueOnce({ data: { batch_id: 13 } });
    const { result } = renderHook(() => useCommittedGraphicUndo(true));
    act(() => { result.current.record(11); });
    await act(async () => { expect(await result.current.undoLast()).toBe('locked'); });
    expect(result.current.canUndo).toBe(true);
    await act(async () => { expect(await result.current.undoLast()).toBe('undone'); });
    await act(async () => { expect(await result.current.redoLast()).toBe('locked'); });
    expect(result.current.canRedo).toBe(true);
    await act(async () => { expect(await result.current.redoLast()).toBe('redone'); });
    expect(api.revertBatch.mock.calls).toEqual([[11], [11], [12], [12]]);
  });

  it('uses the checked inverse receipt for redo and for the next undo', async () => {
    api.revertBatch.mockResolvedValueOnce({ data: { batch_id: 12 } })
      .mockResolvedValueOnce({ data: { batch_id: 13 } });
    const { result } = renderHook(() => useCommittedGraphicUndo(false));
    act(() => { result.current.record(11, true); });
    await act(async () => { expect(await result.current.undoLast()).toBe('undone'); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);
    await act(async () => { expect(await result.current.redoLast()).toBe('redone'); });
    expect(result.current.canRedo).toBe(false);
    expect(result.current.canUndo).toBe(true);
    await act(async () => { expect(await result.current.undoLast()).toBe('undone'); });
    expect(api.revertBatch.mock.calls).toEqual([[11], [12], [13]]);
  });

  it('offers nothing without the right to revert history', () => {
    const { result } = renderHook(() => useCommittedGraphicUndo(false));
    act(() => { result.current.record(1); });
    expect(result.current.canUndo).toBe(false);
  });
});
