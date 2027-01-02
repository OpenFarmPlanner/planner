import { act, renderHook } from '@testing-library/react';
import { useHierarchyDelete } from '../components/hierarchy/hooks/useHierarchyDelete';
import { registerAreaRemovalHandler } from '../components/hierarchy/geometryChange/geometryChangeBridge';
import type { HierarchyRow } from '../components/hierarchy/utils/types';
import type { AreaRemovalReceipt } from '../api/types';
import { loadListRemovalGraphicLayout } from '../pages/graphicalRemovalLayout';

vi.mock('../pages/graphicalRemovalLayout', () => ({ loadListRemovalGraphicLayout: vi.fn() }));

const location: HierarchyRow = { id: 'location-1', type: 'location', level: 0, locationId: 1, name: 'Hof' };
const receipt: AreaRemovalReceipt = {
  kind: 'location', season: null, season_label: '', name: 'Hof', batch_id: 78, count: 1,
  targets: [{ id: 1, name: 'Hof', outcome: 'delete' }],
};

function setup() {
  const request = vi.fn().mockResolvedValue(receipt);
  const unregister = registerAreaRemovalHandler(request);
  const params = {
    fields: [{ id: 10, name: 'Parzelle A', location: 1 }],
    beds: [{ id: 100, name: 'Beet 1', field: 10 }, { id: 101, name: 'Beet 2', field: 20 }],
    fetchData: vi.fn().mockResolvedValue(undefined),
    setLocations: vi.fn(),
    setFields: vi.fn(),
    setBeds: vi.fn(),
    setSelectedRowId: vi.fn(),
    setError: vi.fn(),
  };
  const { result } = renderHook(() => useHierarchyDelete(params));
  const remove = (row = location) => act(async () => { await result.current.deleteHierarchyRowWithUndo(row); });
  return { params, request, remove, unregister };
}

describe('useHierarchyDelete', () => {
  let view: ReturnType<typeof setup>;
  beforeEach(() => { view = setup(); });
  afterEach(() => view.unregister());

  it('removes only the confirmed target and its visible descendants', async () => {
    await view.remove();
    expect(view.request).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'location', targets: [{ id: 1, name: 'Hof' }],
    }));
    expect(view.params.setLocations.mock.calls[0][0]([{ id: 1 }, { id: 2 }])).toEqual([{ id: 2 }]);
    expect(view.params.setFields.mock.calls[0][0](view.params.fields)).toEqual([]);
    expect(view.params.setBeds.mock.calls[0][0](view.params.beds)).toEqual([view.params.beds[1]]);
    expect(view.params.setSelectedRowId.mock.calls[0][0](100)).toBeNull();
    expect(view.params.setSelectedRowId.mock.calls[0][0](101)).toBe(101);
    expect(view.params.fetchData).toHaveBeenCalledWith({ showLoading: false });
  });

  it('retains the selection when a later-season change leaves it available', async () => {
    view.request.mockResolvedValue({
      ...receipt, season: 92, targets: [{ id: 1, name: 'Hof', outcome: 'retire' }],
    });
    await view.remove();
    expect(view.params.setLocations).not.toHaveBeenCalled();
    expect(view.params.setSelectedRowId).not.toHaveBeenCalled();
    expect(view.params.fetchData).toHaveBeenCalledWith({ showLoading: false });
  });

  it('restores the row selection after checked undo without changing a different selection', async () => {
    await view.remove();
    await view.request.mock.calls[0][0].onUndone();
    expect(view.params.setSelectedRowId.mock.lastCall?.[0](null)).toBe(location.id);
    expect(view.params.setSelectedRowId.mock.lastCall?.[0]('location-2')).toBe('location-2');
  });

  it('leaves rows in place when no confirm receipt is received', async () => {
    view.request.mockResolvedValue(null);
    await view.remove();
    expect(view.params.setLocations).not.toHaveBeenCalled();
    expect(view.params.fetchData).not.toHaveBeenCalled();
  });

  it('clears only a local draft without requesting a server removal', async () => {
    await view.remove({ id: -22, type: 'bed', level: 2, bedId: -22 });
    expect(view.request).not.toHaveBeenCalled();
    expect(view.params.setBeds.mock.calls[0][0]([{ id: -22 }, ...view.params.beds])).toEqual(view.params.beds);
  });

  describe('several areas at once (#3330)', () => {
    const beds = [100, 101].map((id): HierarchyRow => ({
      id, type: 'bed', level: 2, bedId: id, field: id === 100 ? 10 : 20, locationId: 1, name: `Beet ${id}`,
    }));
    const removeBeds = async () => {
      const { result } = renderHook(() => useHierarchyDelete(view.params));
      let removed = false;
      await act(async () => { removed = await result.current.deleteHierarchyRowsWithUndo(beds); });
      return removed;
    };

    it('asks for one removal of all of them and hides only what left this season', async () => {
      view.request.mockResolvedValue({
        ...receipt, kind: 'bed', season: 92,
        targets: [{ id: 100, name: 'Beet 100', outcome: 'delete' }, { id: 101, name: 'Beet 101', outcome: 'retire' }],
      });

      expect(await removeBeds()).toBe(true);

      expect(view.request).toHaveBeenCalledTimes(1);
      expect(view.request).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'bed', targets: [{ id: 100, name: 'Beet 100' }, { id: 101, name: 'Beet 101' }],
      }));
      expect(view.params.setBeds.mock.calls[0][0](view.params.beds)).toEqual([view.params.beds[1]]);
    });

    it('keeps the shown Graphic positions of every affected parcel', async () => {
      vi.mocked(loadListRemovalGraphicLayout).mockImplementation(async ({ fieldId }) => ({
        scene_revision: 'r1', inferred_positions: [{ id: fieldId!, x: 0, y: 0 }],
      }));
      await removeBeds();

      const graphicLayout = view.request.mock.calls[0][0].graphicLayout;
      await expect(graphicLayout(new AbortController().signal)).resolves.toEqual({
        scene_revision: 'r1', inferred_positions: [{ id: 10, x: 0, y: 0 }, { id: 20, x: 0, y: 0 }],
      });
    });

    it('reports nothing removed when the confirmation is cancelled', async () => {
      view.request.mockResolvedValue(null);
      expect(await removeBeds()).toBe(false);
      expect(view.params.setBeds).not.toHaveBeenCalled();
    });
  });
});
