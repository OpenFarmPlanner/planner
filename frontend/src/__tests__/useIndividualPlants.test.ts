import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlantingPlan, Season } from '../api/types';
import { useIndividualPlants } from '../pages/useIndividualPlants';

const { listMock, saveMock, removeMock, translateMock, getMock } = vi.hoisted(() => ({
  listMock: vi.fn(), saveMock: vi.fn(), removeMock: vi.fn(), translateMock: vi.fn(), getMock: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    plantingPlanAPI: {
      ...actual.plantingPlanAPI, listIndividualAtLocation: listMock, saveIndividualPlacement: saveMock,
      removeIndividualStems: removeMock, translateIndividualStems: translateMock, get: getMock,
    },
  };
});

const season = { id: 3, start_date: '2026-01-01', end_date: '2026-12-31' } as Season;
const plan = (overrides: Partial<PlantingPlan> = {}) => ({
  id: 7, parcel: 11, updated_at: '2026-05-01T10:00:00Z',
  individual_positions: [{ id: 'a', x_m: 1, y_m: 1 }, { id: 'b', x_m: 2, y_m: 3 }],
  ...overrides,
}) as PlantingPlan;
const conflict = (data: object = {}) => new AxiosError('conflict', '409', undefined, undefined, {
  status: 409, statusText: 'Conflict', data, headers: {}, config: { headers: new AxiosHeaders() },
});
const stale = { subject: 'planting_plan', actor: 'other', name: 'Julia' };

describe('useIndividualPlants position drafts', () => {
  beforeEach(() => {
    listMock.mockReset();
    saveMock.mockReset();
    getMock.mockReset();
    translateMock.mockReset();
    removeMock.mockReset();
  });

  it('refreshes the location lock state after a stale draft save', async () => {
    listMock.mockResolvedValue({ results: [plan()] });
    saveMock.mockRejectedValue(new AxiosError('conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'graphic_position_locked' }, headers: {},
      config: { headers: new AxiosHeaders() },
    }));
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useIndividualPlants(5, season, true, undefined, false, refresh));
    await waitFor(() => expect(result.current.plans).toHaveLength(1));
    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    act(() => result.current.changeStem('b', { x_m: 4, y_m: 5 }));
    await act(async () => { await result.current.save(); });
    expect(result.current.editor.error).toBe('positionLocked');
    expect(refresh).toHaveBeenCalledExactlyOnceWith(5);
  });

  it('saves a moved stem with the plan version and keeps the other stems', async () => {
    listMock.mockResolvedValue({ results: [plan()] });
    saveMock.mockImplementation((_id, _version, data) => Promise.resolve({
      data: plan({ updated_at: '2026-05-01T10:05:00Z', individual_positions: data.individual_positions }),
    }));
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(1));

    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    act(() => result.current.changeStem('b', { x_m: 4, y_m: 5 }));
    expect(saveMock).not.toHaveBeenCalled();
    await act(async () => { await result.current.save(); });

    expect(saveMock).toHaveBeenCalledWith(7, '2026-05-01T10:00:00Z', {
      individual_positions: [{ id: 'a', x_m: 1, y_m: 1 }, { id: 'b', x_m: 4, y_m: 5 }],
    });
    expect(result.current.plans[0].individual_positions?.[1]).toMatchObject({ x_m: 4, y_m: 5 });
    expect(result.current.editor.draft).toBeNull();
  });

  it.each(['placement', 'removal'])('keeps a confirmed %s through an older list reload', async action => {
    const original = plan();
    const [first, second] = original.individual_positions!;
    const saved = plan({ updated_at: '2026-05-01T10:05:00Z', individual_positions: action === 'placement'
      ? [{ ...first, x_m: 2, y_m: 4 }, second] : [first] });
    let finishReload: () => void = () => undefined;
    listMock.mockResolvedValueOnce({ results: [original] }).mockReturnValueOnce(new Promise(resolve => {
      finishReload = () => resolve({ results: [original] });
    })).mockResolvedValue({ results: [saved] });
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toEqual([original]));

    act(() => result.current.refresh());
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    if (action === 'placement') {
      saveMock.mockResolvedValueOnce({ data: saved });
      act(() => result.current.startDraft({ kind: 'field', id: 11 }, original));
      act(() => result.current.changeStem('a', { x_m: 2, y_m: 4 }));
      await act(async () => { await result.current.save(); });
    } else {
      removeMock.mockResolvedValueOnce({ data: { batch_id: 21, plans: [saved] } });
      await act(async () => {
        expect(await result.current.removeSavedStems([{ planId: 7, stemIds: ['b'] }], 'position')).toBe(21);
      });
    }
    expect(result.current.plans).toEqual([saved]);
    await act(async () => { finishReload(); });
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(3));
    expect(result.current.plans).toEqual([saved]);
  });

  it('preserves the draft when the stored plan has changed elsewhere', async () => {
    listMock.mockResolvedValue({ results: [plan()] });
    saveMock.mockRejectedValueOnce(conflict({ code: 'individual_placement_changed', conflict: stale }));
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(1));

    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    act(() => result.current.changeStem('b', { x_m: 4, y_m: 5 }));
    await act(async () => { await result.current.save(); });

    expect(result.current.editor).toMatchObject({ draft: { conflict: stale }, saving: false });
    expect(result.current.editor.draft?.stems[1]).toMatchObject({ x_m: 4, y_m: 5 });
    expect(result.current.plans[0].individual_positions?.[1]).toMatchObject({ x_m: 2, y_m: 3 });
    act(() => result.current.updateDraft({ canopy: 4.2 }));
    act(() => result.current.changeStem('b', { x_m: 3, y_m: 5 }));
    expect(result.current.editor.draft).toMatchObject({ conflict: stale, canopy: 4.2 });
    expect(result.current.purePositionEdit).toBe(false);
    await act(async () => { await result.current.save(); });
    expect(saveMock).toHaveBeenCalledTimes(1);
    act(() => result.current.update({ draft: null }));
    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    expect(result.current.editor.draft).not.toHaveProperty('conflict');
  });

  it.each([
    ['individual_request_changed', 'requestChanged'],
    ['individual_placement_changed', 'placementUnavailable'],
    ['unclassified_conflict', 'saveFailed'],
  ])('keeps %s separate from a stale write', async (code, message) => {
    listMock.mockResolvedValue({ results: [plan()] });
    saveMock.mockRejectedValueOnce(conflict({ code }));
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(1));
    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    await act(async () => { await result.current.save(); });
    expect(result.current.editor.error).toBe(message);
    expect(result.current.editor.draft).not.toBeNull();
  });

  it.each(['move', 'remove'])('refreshes confirmed positions after a stale direct %s', async action => {
    const original = plan();
    const confirmed = plan({ updated_at: '2026-05-01T10:01:00Z', individual_count: 4,
      individual_positions: [{ id: 'a', x_m: 3, y_m: 1 }, original.individual_positions![1]] });
    listMock.mockResolvedValueOnce({ results: [original] }).mockResolvedValue({ results: [confirmed] });
    getMock.mockResolvedValueOnce({ data: confirmed });
    const failure = conflict({ code: 'individual_placement_changed', conflict: stale });
    translateMock.mockRejectedValueOnce(failure);
    removeMock.mockRejectedValueOnce(failure);
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toEqual([original]));
    await act(async () => {
      if (action === 'move') await result.current.moveSavedStem(original, 'a', { dx_m: 0.3, dy_m: 0 });
      else await result.current.removeSavedStems([{ planId: 7, stemIds: ['a'] }], 'position');
    });
    await waitFor(() => expect(result.current.plans).toEqual([confirmed]));
    expect(result.current).toMatchObject({ moveError: stale, moveErrorAction: action });
    expect(result.current.editor.draft).toBeNull();
  });

  it.each(['success', 'failure'])('ignores a superseded save (%s) after returning to a location', async outcome => {
    let finishSave: () => void = () => undefined;
    listMock.mockImplementation((location: number) => Promise.resolve({
      results: location === 5 ? [plan({ updated_at: `v${listMock.mock.calls.length}` })] : [],
    }));
    saveMock.mockReturnValueOnce(new Promise((resolve, reject) => {
      finishSave = () => outcome === 'success' ? resolve({ data: plan({ updated_at: 'saved' }) }) : reject(conflict());
    }));
    const { result, rerender } = renderHook(({ location }) => useIndividualPlants(location, season, true), {
      initialProps: { location: 5 },
    });
    await waitFor(() => expect(result.current.plans).toHaveLength(1));

    act(() => result.current.startDraft({ kind: 'field', id: 11 }, result.current.plans[0]));
    act(() => result.current.changeStem('b', { x_m: 4, y_m: 5 }));
    let save: Promise<unknown> = Promise.resolve();
    act(() => { save = result.current.save(); });
    rerender({ location: 6 });
    await waitFor(() => expect(result.current.plans).toHaveLength(0));
    rerender({ location: 5 });
    await waitFor(() => expect(result.current.plans[0]?.updated_at).toBe('v3'));
    await act(async () => { finishSave(); await save; });

    expect(result.current.plans[0]).toMatchObject({ updated_at: 'v3' });
    expect(result.current.editor).toMatchObject({ error: null, draft: null, saving: false });
  });
});

describe('useIndividualPlants plant removal (#1727)', () => {
  beforeEach(() => {
    listMock.mockReset();
    removeMock.mockReset();
  });

  it('removes plants across plans in one batch with each plan version, or only their positions', async () => {
    listMock.mockResolvedValue({ results: [plan({ individual_count: 5 }), plan({ id: 8, updated_at: '2026-05-02T10:00:00Z' })] });
    removeMock.mockImplementation(data => Promise.resolve({ data: { batch_id: 21, plans: data.plans.map(
      (entry: { plan: number }) => plan({ id: entry.plan, individual_count: entry.plan === 7 ? 4 : null,
        individual_positions: [{ id: 'a', x_m: 1, y_m: 1 }] })) } }));
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(2));

    let removed: number | null = null;
    await act(async () => {
      removed = await result.current.removeSavedStems([{ planId: 7, stemIds: ['b'] }, { planId: 8, stemIds: ['b'] }], 'plant');
    });
    expect(removed).toBe(21);
    expect(removeMock).toHaveBeenLastCalledWith({
      request_id: expect.any(String), mode: 'plant',
      plans: [
        { plan: 7, placement_updated_at: '2026-05-01T10:00:00Z', stems: ['b'] },
        { plan: 8, placement_updated_at: '2026-05-02T10:00:00Z', stems: ['b'] },
      ],
    });
    expect(result.current.plans.find(item => item.id === 7)).toMatchObject({ individual_count: 4 });

    await act(async () => { await result.current.removeSavedStems([{ planId: 7, stemIds: ['a'] }], 'position'); });
    expect(removeMock).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'position' }));
  });

  it('saves nothing when any selected plan would lose its last plant or rewrite recorded losses', async () => {
    listMock.mockResolvedValue({ results: [
      plan({ individual_positions: [{ id: 'a', x_m: 1, y_m: 1 }] }),
      plan({ id: 8, individual_count: 3, crop_loss_count: 1 }),
      plan({ id: 9 }),
    ] });
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(3));

    await act(async () => {
      expect(await result.current.removeSavedStems([{ planId: 9, stemIds: ['a'] }, { planId: 7, stemIds: ['a'] }], 'plant')).toBeNull();
      expect(await result.current.removeSavedStems([{ planId: 9, stemIds: ['a'] }, { planId: 8, stemIds: ['a'] }], 'plant')).toBeNull();
    });
    expect(removeMock).not.toHaveBeenCalled();
  });

  it('reports a server conflict and reloads instead of keeping stale plans', async () => {
    listMock.mockResolvedValue({ results: [plan()] });
    removeMock.mockRejectedValue(new AxiosError('conflict', '409', undefined, undefined, {
      status: 409, statusText: 'Conflict', data: { code: 'individual_removal_protected' }, headers: {},
      config: { headers: new AxiosHeaders() },
    }));
    const { result } = renderHook(() => useIndividualPlants(5, season, true));
    await waitFor(() => expect(result.current.plans).toHaveLength(1));

    await act(async () => { await result.current.removeSavedStems([{ planId: 7, stemIds: ['b'] }], 'plant'); });
    expect(result.current.moveError).toBe('removalProtected');
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });
});
