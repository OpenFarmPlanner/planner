import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GrowingAreaPlanSummary } from '../api/types';
import { GEOMETRY_CHANGE_COMMITTED_EVENT } from '../components/hierarchy/geometryChange/geometryChangeBridge';
import { useGrowingAreaPlans } from '../components/hierarchy/hooks/useGrowingAreaPlans';
import { GROWING_AREA_UNDONE_EVENT } from '../components/hierarchy/hooks/useHierarchyData';

const mocks = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('../api/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/api')>(),
  plantingPlanAPI: { listGrowingAreaPlans: mocks.list },
}));

interface PendingRead {
  signal: AbortSignal;
  answer: (plants: number) => Promise<void>;
  fail: () => Promise<void>;
}

let reads: PendingRead[] = [];
const send = (name: string) => act(() => { window.dispatchEvent(new Event(name)); });
const counts = (plans: readonly GrowingAreaPlanSummary[]) => plans.map(plan => plan.plants_count);

function renderPlans() {
  return renderHook(
    ({ projectId, seasonId }: { projectId: number | null; seasonId?: number }) => (
      useGrowingAreaPlans(projectId, seasonId)
    ),
    { initialProps: { projectId: 1 as number | null, seasonId: 10 } },
  );
}

async function renderLoaded() {
  const hook = renderPlans();
  await reads[0].answer(800);
  return hook;
}

describe('useGrowingAreaPlans', () => {
  beforeEach(() => {
    reads = [];
    mocks.list.mockReset().mockImplementation((signal: AbortSignal) => new Promise((resolve, reject) => {
      reads.push({
        signal,
        answer: async plants => { await act(async () => resolve({ results: [{ id: 1, plants_count: plants }] })); },
        fail: async () => { await act(async () => reject(new Error('offline'))); },
      });
    }));
  });

  it.each([GEOMETRY_CHANGE_COMMITTED_EVENT, GROWING_AREA_UNDONE_EVENT])(
    'loads again after %s and keeps the old plans until the answer arrives',
    async (name) => {
      const { result } = await renderLoaded();

      send(name);

      expect(reads).toHaveLength(2);
      expect(counts(result.current.plans)).toEqual([800]);
      expect(result.current.loading).toBe(false);
      await reads[1].answer(720);
      expect(counts(result.current.plans)).toEqual([720]);
    },
  );

  it('ignores an older answer that arrives after a newer one', async () => {
    const { result } = await renderLoaded();

    send(GEOMETRY_CHANGE_COMMITTED_EVENT);
    send(GROWING_AREA_UNDONE_EVENT);

    expect(reads[1].signal.aborted).toBe(true);
    await reads[2].answer(720);
    await reads[1].answer(800);
    expect(counts(result.current.plans)).toEqual([720]);
  });

  it.each([{ projectId: 2, seasonId: 10 }, { projectId: 1, seasonId: 11 }])(
    'drops the plans and a running reload when the scope changes to %o',
    async (next) => {
      const { result, rerender } = await renderLoaded();
      send(GEOMETRY_CHANGE_COMMITTED_EVENT);

      rerender(next);

      expect(result.current.plans).toEqual([]);
      expect(result.current.loading).toBe(true);
      expect(reads[1].signal.aborted).toBe(true);
      await reads[1].answer(720);
      expect(result.current.plans).toEqual([]);
      await reads[2].answer(5);
      expect(counts(result.current.plans)).toEqual([5]);
    },
  );

  it('keeps the shown plans when a reload fails, also while retrying', async () => {
    const { result } = await renderLoaded();
    send(GEOMETRY_CHANGE_COMMITTED_EVENT);

    await reads[1].fail();

    expect(result.current.failed).toBe(true);
    expect(counts(result.current.plans)).toEqual([800]);

    act(() => result.current.refresh());
    expect(counts(result.current.plans)).toEqual([800]);
    expect(result.current.loading).toBe(false);
    await reads[2].answer(720);
    expect(result.current.failed).toBe(false);
    expect(counts(result.current.plans)).toEqual([720]);
  });

  it('shows the loading state when a failed first load is retried', async () => {
    const { result } = renderPlans();
    await reads[0].fail();
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);

    act(() => result.current.refresh());

    expect(result.current.failed).toBe(false);
    expect(result.current.loading).toBe(true);
    await reads[1].answer(800);
    expect(counts(result.current.plans)).toEqual([800]);
  });

  it('reads nothing after an event while the list is not shown', () => {
    renderHook(() => useGrowingAreaPlans(null, 10));

    send(GEOMETRY_CHANGE_COMMITTED_EVENT);

    expect(reads).toHaveLength(0);
  });
});
