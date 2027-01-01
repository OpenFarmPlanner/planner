import { act, renderHook, waitFor } from '@testing-library/react';
import { AxiosError } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GraphicAppendGroup, GraphicPlacementInput, GraphicPlacementScene, PlantingPlan, Season } from '../api/types';
import { useIndividualPlants } from '../pages/useIndividualPlants';

const { listMock, getMock, previewMock, writeMock, saveMock } = vi.hoisted(() => ({
  listMock: vi.fn(), getMock: vi.fn(), previewMock: vi.fn(), writeMock: vi.fn(), saveMock: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    plantingPlanAPI: {
      ...actual.plantingPlanAPI, listIndividualAtLocation: listMock, get: getMock, previewGraphicPlacement: previewMock,
      saveGraphicPlacement: writeMock, saveIndividualPlacement: saveMock,
    },
  };
});

const season = { id: 3, start_date: '2026-01-01', end_date: '2026-12-31' } as Season;
const bed = { kind: 'bed', id: 11 } as const;
const otherBed = { kind: 'bed', id: 12 } as const;
const scene: GraphicPlacementScene = { location: 5, origin_x: 0, origin_y: 0, footprints: [] };
const point = (x: number, parent: typeof bed | typeof otherBed = bed) => ({
  x_m: x, y_m: 1, graphic: { x_m: x, y_m: 1, parent },
});
const plan = (id: number, positions: number, bedId = 11, version = 1): PlantingPlan => ({
  id, bed: bedId, placement_mode: 'individual_bed', individual_count: null, updated_at: `2026-05-01T10:00:0${version}Z`,
  individual_positions: Array.from({ length: positions }, (_, index) => ({ id: `${id}-${index}`, x_m: index, y_m: 1 })),
}) as PlantingPlan;
const rejected = () => new AxiosError('offline', 'ERR_NETWORK');
const notFound = () => new AxiosError('not found', 'ERR_BAD_REQUEST', undefined, undefined, {
  status: 404, data: {}, statusText: 'Not Found', headers: {}, config: {} as never,
});
const group = (candidates: number[], parent: typeof bed | typeof otherBed = bed): GraphicAppendGroup => ({
  parent, match_token: 'token', added: 1, candidates: candidates.map(id => ({ plan: id, total: 2, positioned: 2 })),
});

/** A backend double that creates a plan for the first point and appends to it afterwards. */
function fakeBackend(existing: PlantingPlan[] = [], groups: GraphicAppendGroup[] = []) {
  const stored = new Map(existing.map(item => [item.id!, item]));
  let nextPlan = 100;
  let version = 2;
  listMock.mockImplementation(() => Promise.resolve({ results: [...stored.values()] }));
  getMock.mockImplementation((id: number) => {
    const found = stored.get(id);
    return found ? Promise.resolve({ data: found }) : Promise.reject(notFound());
  });
  previewMock.mockImplementation((input: GraphicPlacementInput) => Promise.resolve({ data: {
    groups: input.points.length ? [groups.find(item => item.parent.id === input.points[0].parent.id)
      ?? group([], input.points[0].parent)] : [],
  } }));
  writeMock.mockImplementation((input: GraphicPlacementInput) => {
    const parentId = input.plan === undefined
      ? input.append_choices?.[0]?.parent.id ?? input.points[0].parent.id : stored.get(input.plan)!.bed!;
    const id = input.plan ?? input.append_choices?.[0]?.plan ?? nextPlan++;
    const before = stored.get(id) ?? plan(id, 0, parentId);
    const after = plan(id, (before.individual_positions?.length ?? 0) + input.points.length, parentId, version++);
    stored.set(id, after);
    return Promise.resolve({ data: { plans: [after], undo_batch_id: 40 + version } });
  });
  return stored;
}

const startDirect = async (onDirectWrite = vi.fn()) => {
  const hook = renderHook(() => useIndividualPlants(5, season, true, undefined, false, undefined, onDirectWrite));
  await waitFor(() => expect(listMock).toHaveBeenCalled());
  act(() => hook.result.current.provideScene(scene));
  act(() => hook.result.current.startDraft(bed));
  return { ...hook, onDirectWrite };
};

describe('useIndividualPlants direct placement (#2716)', () => {
  beforeEach(() => {
    listMock.mockReset();
    getMock.mockReset();
    previewMock.mockReset();
    writeMock.mockReset();
    saveMock.mockReset();
  });

  it('writes a new plan with the first plant and lets later plants join it, one write each', async () => {
    fakeBackend();
    const { result, onDirectWrite } = await startDirect();
    expect(result.current.editor.draft?.direct).toBe(true);

    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(writeMock.mock.calls[0][0]).toMatchObject({ points: [point(1).graphic], append_choices: [{ plan: null }] });

    act(() => result.current.addStem(point(2)));
    await waitFor(() => expect(result.current.plans[0].individual_positions).toHaveLength(2));
    act(() => result.current.addStem(point(3)));
    await waitFor(() => expect(result.current.plans[0].individual_positions).toHaveLength(3));

    expect(writeMock).toHaveBeenCalledTimes(3);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(writeMock.mock.calls[1][0]).toMatchObject({ plan: 100, placement_updated_at: '2026-05-01T10:00:02Z' });
    expect(writeMock.mock.calls[2][0]).toMatchObject({ plan: 100, points: [point(3).graphic] });
    expect(result.current.plans).toHaveLength(1);
    expect(result.current.directUnsaved).toBe(false);
    expect(result.current.editor.draft?.stems).toHaveLength(3);
    expect(onDirectWrite).toHaveBeenCalledTimes(3);
  });

  it('adds no plant and names the missing location size for a point without a location frame (#3304)', async () => {
    fakeBackend();
    const { result } = await startDirect();

    let added = true;
    act(() => { added = result.current.addStem({ x_m: 1, y_m: 1 }); });

    expect(added).toBe(false);
    expect(result.current.editor.toolNotice?.problem).toBe('locationSizeMissing');
    expect(result.current.editor.draft?.stems).toEqual([]);
    expect(result.current.directUnsaved).toBe(false);
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('keeps plants placed while the plan is being created and writes them into that plan', async () => {
    fakeBackend();
    let finishFirst: () => void = () => undefined;
    const original = writeMock.getMockImplementation()!;
    writeMock.mockImplementationOnce(input => new Promise(resolve => {
      finishFirst = () => resolve(original(input));
    }));
    const { result } = await startDirect();

    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(writeMock).toHaveBeenCalledTimes(1));
    act(() => result.current.addStem(point(2)));
    act(() => result.current.addStem(point(3)));
    expect(result.current.directUnsaved).toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(1);

    await act(async () => { finishFirst(); });
    await waitFor(() => expect(result.current.plans[0].individual_positions).toHaveLength(3));

    expect(writeMock.mock.calls.slice(1).map(call => call[0].plan)).toEqual([100, 100]);
    expect(result.current.plans).toHaveLength(1);
    expect(result.current.directUnsaved).toBe(false);
  });

  it('joins the one matching plan without asking', async () => {
    fakeBackend([plan(7, 2)], [group([7])]);
    const { result } = await startDirect();
    act(() => result.current.addStem(point(5)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(7));
    expect(writeMock.mock.calls[0][0]).toMatchObject({ append_choices: [{ plan: 7 }] });
    expect(result.current.editor.question).toBeNull();
  });

  it('adds later plants to the count of a joined plan so its pending plants stay pending', async () => {
    fakeBackend([{ ...plan(7, 2), individual_count: 5 }], [group([7])]);
    writeMock.mockImplementationOnce(() => Promise.resolve({
      data: { plans: [{ ...plan(7, 3, 11, 5), individual_count: 6 }], undo_batch_id: 1 },
    }));
    const { result } = await startDirect();

    act(() => result.current.addStem(point(5)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(7));
    expect(result.current.editor.draft?.count).toBeUndefined();
    act(() => result.current.addStem(point(6)));
    await waitFor(() => expect(writeMock).toHaveBeenCalledTimes(2));
    expect(writeMock.mock.calls[1][0]).toMatchObject({ plan: 7, individual_count: 7 });
    expect(result.current.editor.error).toBeNull();
  });

  it('asks once when several plans match, keeps the plant unsaved and applies the answer', async () => {
    fakeBackend([plan(7, 2), plan(8, 1)], [group([7, 8])]);
    const { result } = await startDirect();

    act(() => result.current.addStem(point(5)));
    await waitFor(() => expect(result.current.editor.question).not.toBeNull());
    expect(writeMock).not.toHaveBeenCalled();
    expect(result.current.directUnsaved).toBe(true);

    act(() => result.current.answerQuestion(8));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(8));
    expect(writeMock.mock.calls[0][0]).toMatchObject({ append_choices: [{ plan: 8 }] });

    act(() => result.current.addStem(point(6)));
    await waitFor(() => expect(writeMock).toHaveBeenCalledTimes(2));
    expect(previewMock).toHaveBeenCalledTimes(2);
    expect(writeMock.mock.calls[1][0]).toMatchObject({ plan: 8 });
    expect(result.current.editor.question).toBeNull();
  });

  it('starts a new plan when the grower answers with a new plan', async () => {
    fakeBackend([plan(7, 2), plan(8, 1)], [group([7, 8])]);
    const { result } = await startDirect();
    act(() => result.current.addStem(point(5)));
    await waitFor(() => expect(result.current.editor.question).not.toBeNull());
    act(() => result.current.answerQuestion(null));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    expect(writeMock.mock.calls[0][0]).toMatchObject({ append_choices: [{ plan: null }] });
  });

  it('gives another growing area its own plan and returns to that plan later', async () => {
    fakeBackend();
    const { result } = await startDirect();
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));

    act(() => result.current.addStem(point(2, otherBed)));
    await waitFor(() => expect(result.current.plans).toHaveLength(2));
    expect(writeMock.mock.calls[1][0]).toMatchObject({ append_choices: [{ plan: null, parent: otherBed }] });
    expect(result.current.editor.draft?.planId).toBe(100);

    act(() => result.current.addStem(point(3)));
    act(() => result.current.addStem(point(4, otherBed)));
    await waitFor(() => expect(writeMock).toHaveBeenCalledTimes(4));
    expect(writeMock.mock.calls.slice(2).map(call => call[0].plan).sort()).toEqual([100, 101]);
    expect(result.current.plans.map(item => item.individual_positions?.length).sort()).toEqual([2, 2]);
  });

  it('keeps a plant that could not be saved visible, then retries or discards it', async () => {
    fakeBackend();
    writeMock.mockRejectedValueOnce(rejected());
    const { result } = await startDirect();

    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.error).toBe('saveFailed'));
    expect(result.current.editor.draft?.stems).toHaveLength(1);
    expect(result.current.directUnsaved).toBe(true);
    expect(writeMock).toHaveBeenCalledTimes(1);

    act(() => result.current.discardUnsaved());
    expect(result.current.editor.draft?.stems).toHaveLength(0);
    expect(result.current.editor.error).toBeNull();
    expect(result.current.directUnsaved).toBe(false);

    writeMock.mockRejectedValueOnce(rejected());
    act(() => result.current.addStem(point(2)));
    await waitFor(() => expect(result.current.editor.error).toBe('saveFailed'));
    const requestId = writeMock.mock.calls.at(-1)![0].request_id;
    act(() => result.current.update({ error: null }));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    expect(writeMock.mock.calls.at(-1)![0].request_id).toBe(requestId);
  });

  it('shows the saved plants again when the last plant is taken back elsewhere', async () => {
    const stored = fakeBackend();
    const { result } = await startDirect();
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));

    stored.delete(100);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    expect(result.current.editor.draft).toMatchObject({ stems: [], direct: true });
    expect(result.current.editor.draft?.areaPlans).toEqual({});

    act(() => result.current.addStem(point(2)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeDefined());
    expect(writeMock.mock.calls.at(-1)![0]).toMatchObject({ append_choices: [{ plan: null }] });
  });

  it('saves a changed plant diameter of the session plan like a saved plan edit', async () => {
    fakeBackend();
    saveMock.mockImplementation((_id, _version, data) => Promise.resolve({
      data: { ...plan(100, 1, 11, 9), estimated_canopy_diameter_m: data.estimated_canopy_diameter_m },
    }));
    const { result } = await startDirect();
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));

    act(() => result.current.updateDraft({ canopy: 0.4 }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][2]).toMatchObject({ estimated_canopy_diameter_m: 0.4 });
    expect(writeMock).toHaveBeenCalledTimes(1);
  });

  it('drops a plant a blocked write rejects instead of resending it', async () => {
    fakeBackend();
    const blocked = new AxiosError('blocked', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 409, data: { assessment: { blockers: [] } }, statusText: 'Conflict', headers: {}, config: {} as never,
    });
    writeMock.mockRejectedValueOnce(blocked);
    const { result } = await startDirect();
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.blockedMove).not.toBeNull());
    await waitFor(() => expect(result.current.editor.draft?.stems).toHaveLength(0));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(writeMock).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for a cancelled draft', async () => {
    fakeBackend();
    const { result } = await startDirect();
    act(() => result.current.update({ draft: null }));
    expect(writeMock).not.toHaveBeenCalled();
    expect(previewMock).not.toHaveBeenCalled();
  });

  it('reattaches the session plan when Redo restores plants after Undo removed the plan (#2771)', async () => {
    const stored = fakeBackend();
    const { result } = await startDirect();

    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    act(() => result.current.addStem(point(2)));
    await waitFor(() => expect(result.current.editor.draft?.stems).toHaveLength(2));
    act(() => result.current.addStem(point(3)));
    await waitFor(() => expect(result.current.editor.draft?.stems).toHaveLength(3));

    // Undo all three plants: the plan is deleted and the session returns to Cancel.
    stored.delete(100);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    expect(result.current.editor.draft?.areaPlans).toEqual({});
    expect(result.current.editor.draft?.stems).toEqual([]);

    // Redo restores the plan with 1, 2, then 3 plants: the session follows it immediately.
    stored.set(100, plan(100, 1, 11, 6));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    expect(result.current.editor.planId).toBe(100);
    expect(result.current.editor.draft?.areaPlans).toEqual({ 'bed:11': 100 });
    expect(result.current.editor.draft?.stems).toHaveLength(1);

    stored.set(100, plan(100, 2, 11, 7));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.stems).toHaveLength(2));
    stored.set(100, plan(100, 3, 11, 8));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.stems).toHaveLength(3));

    // Undoing all three again clears planId again; redoing restores it again.
    stored.delete(100);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    stored.set(100, plan(100, 1, 11, 9));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
  });

  it('restores multiple growing areas across Undo and Redo in order (#2771)', async () => {
    const stored = fakeBackend();
    const { result } = await startDirect();

    act(() => result.current.addStem(point(1, bed)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    act(() => result.current.addStem(point(2, otherBed)));
    await waitFor(() => expect(result.current.editor.draft?.areaPlans).toEqual({ 'bed:11': 100, 'bed:12': 101 }));

    // Undo second area, then first area.
    stored.delete(101);
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.editor.draft?.areaPlans).toEqual({ 'bed:11': 100 }));
    expect(result.current.editor.draft?.planId).toBe(100);

    stored.delete(100);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    expect(result.current.editor.draft?.areaPlans).toEqual({});

    // Redo first area, then second area.
    stored.set(100, plan(100, 1, 11, 6));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    expect(result.current.editor.draft?.areaPlans).toEqual({ 'bed:11': 100 });

    stored.set(101, plan(101, 1, 12, 7));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    await waitFor(() => expect(result.current.editor.draft?.areaPlans).toEqual({ 'bed:11': 100, 'bed:12': 101 }));
  });

  it('clears undone-plan restore tracking when switching tool, changing crop, or cancelling (#2771)', async () => {
    const stored = fakeBackend();
    const { result } = await startDirect();

    // 1. Switching tool clears restore tracking so a later Redo does not hijack the new tool.
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(100));
    stored.delete(100);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    act(() => result.current.update({ placing: 'row' }));
    stored.set(100, plan(100, 1, 11, 6));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.plans).toHaveLength(1));
    expect(result.current.editor.draft?.planId).toBeUndefined();
    expect(result.current.editor.draft?.areaPlans).toEqual({});

    // 2. Changing crop clears restore tracking.
    stored.clear();
    act(() => result.current.startDraft(bed));
    act(() => result.current.addStem(point(2)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(101));
    stored.delete(101);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    act(() => result.current.updateDraft({ crop: 99 }));
    stored.set(101, plan(101, 1, 11, 7));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.plans).toHaveLength(1));
    expect(result.current.editor.draft?.planId).toBeUndefined();

    // 3. Closing/cancelling and starting a new session clears restore tracking.
    stored.clear();
    act(() => result.current.startDraft(bed));
    act(() => result.current.addStem(point(3)));
    await waitFor(() => expect(result.current.editor.draft?.planId).toBe(102));
    stored.delete(102);
    await act(async () => { await result.current.refreshSavedStemDraft('undo'); });
    await waitFor(() => expect(result.current.editor.draft?.planId).toBeUndefined());
    act(() => result.current.update({ open: false, draft: null, placing: null }));
    act(() => result.current.startDraft(bed));
    stored.set(102, plan(102, 1, 11, 8));
    await act(async () => { await result.current.refreshSavedStemDraft('redo'); });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.plans).toHaveLength(1));
    expect(result.current.editor.draft?.planId).toBeUndefined();
  });

  it('tracks the underlying error cause for failed direct placement and explains every cause cleanly (#2777)', async () => {
    const { explainIndividualPlantError } = await import('../pages/useIndividualPlants');
    const { default: i18n, loadLanguages } = await import('../i18n/config');
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de', ['fields', 'common']);

    fakeBackend();
    const forbidden = new AxiosError('forbidden', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 403, data: { detail: 'You do not have permission to perform this action.' },
      statusText: 'Forbidden', headers: {}, config: {} as never,
    });
    writeMock.mockRejectedValueOnce(forbidden);
    const { result } = await startDirect();
    act(() => result.current.addStem(point(1)));
    await waitFor(() => expect(result.current.editor.error).toBe('saveFailed'));
    expect(result.current.editor.errorCause).toBe(forbidden);

    const explained403 = explainIndividualPlantError(result.current.editor.error, result.current.editor.errorCause, t);
    expect(explained403?.retryable).toBe(false);
    expect(explained403?.message).toContain(t('individualPlants.saveFailed'));
    expect(explained403?.message).toContain(t('common:errors.saveCauses.forbidden'));

    const timeoutErr = new AxiosError('timeout', 'ECONNABORTED');
    const explainedTimeout = explainIndividualPlantError('saveFailed', timeoutErr, t);
    expect(explainedTimeout?.retryable).toBe(true);
    expect(explainedTimeout?.message).toContain(t('individualPlants.saveUnconfirmed'));
    expect(explainedTimeout?.message).toContain(t('common:errors.saveCauses.timeout'));

    const explainedOffline = explainIndividualPlantError('saveFailed', rejected(), t);
    expect(explainedOffline?.retryable).toBe(true);
    expect(explainedOffline?.message).toContain(t('common:errors.saveCauses.offline'));

    const explained404 = explainIndividualPlantError('saveFailed', notFound(), t);
    expect(explained404?.retryable).toBe(false);
    expect(explained404?.message).toContain(t('common:errors.saveCauses.notFound'));
  });
});

