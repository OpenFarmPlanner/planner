import { act, renderHook } from '@testing-library/react';
import { getDeleteDialogCropName, useCropDelete } from '../pages/useCropDelete';
import type { Crop } from '../api/api';

const api = vi.hoisted(() => ({
  del: vi.fn(),
  undelete: vi.fn(),
  deletePreview: vi.fn(),
}));

vi.mock('../api/api', () => ({
  cropAPI: { delete: api.del, undelete: api.undelete, deletePreview: api.deletePreview },
}));

vi.mock('../i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function crop(id: number, name: string): Crop {
  return { id, name, variety: '' } as Crop;
}

const CROPS = [crop(1, 'Salat'), crop(2, 'Tomate'), crop(3, 'Gurke')];

function setup(selectedCropId: number | undefined = undefined, initialCrops: Crop[] = CROPS) {
  let crops = [...initialCrops];
  const setCrops = vi.fn((updater: unknown) => {
    crops = typeof updater === 'function'
      ? (updater as (prev: Crop[]) => Crop[])(crops)
      : (updater as Crop[]);
  });
  const updateSelectedCropId = vi.fn();
  const showSnackbar = vi.fn();
  const reloadCrops = vi.fn().mockResolvedValue(true);
  const view = renderHook(() => useCropDelete({
    crops: initialCrops,
    setCrops: setCrops as never,
    selectedCropId,
    updateSelectedCropId,
    showSnackbar,
    reloadCrops,
  }));
  return {
    ...view,
    setCrops,
    updateSelectedCropId,
    showSnackbar,
    reloadCrops,
    currentCrops: () => crops,
    addCrop: (added: Crop) => { crops = [...crops, added]; },
  };
}

/** Open the confirm dialog for one crop and confirm it. */
async function deleteCrop(view: ReturnType<typeof setup>, target: Crop) {
  act(() => { view.result.current.handleDelete(target); });
  await act(async () => { await view.result.current.handleDeleteConfirm(); });
}

describe('useCropDelete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    api.del.mockResolvedValue({ data: {} });
    api.undelete.mockResolvedValue({ data: {} });
    api.deletePreview.mockResolvedValue({ data: { crop_ids: [], variety_count: 0 } });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('queues an undoable deletion after the delete succeeds', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);

    expect(api.del).toHaveBeenCalledWith(2, { expectedCropIds: [2] });
    expect(view.result.current.pendingCropDeletions).toHaveLength(1);
    expect(view.result.current.pendingCropDeletions[0].visible).toBe(true);
  });

  it('queues nothing when the delete request fails', async () => {
    api.del.mockRejectedValue(new Error('boom'));
    const view = setup();

    await deleteCrop(view, CROPS[1]);

    expect(view.result.current.pendingCropDeletions).toHaveLength(0);
    expect(view.showSnackbar).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('undeletes on the server and clears the entry', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;

    await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });

    expect(api.undelete).toHaveBeenCalledWith(2);
    expect(view.result.current.pendingCropDeletions).toHaveLength(0);
  });

  it('puts a restored crop back in its original position, not at the end', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;
    // A crop that arrived after the delete. Without it every crop on screen is
    // one the restore already orders, and appending would be indistinguishable
    // from restoring in place.
    view.addCrop(crop(4, 'Zucchini'));

    await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });

    expect(view.currentCrops().map((c) => c.id)).toEqual([1, 2, 3, 4]);
  });

  it('keeps the entry when the undelete fails, so the user can retry', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;
    api.undelete.mockRejectedValue(new Error('boom'));

    await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });

    expect(view.result.current.pendingCropDeletions).toHaveLength(1);
    expect(view.showSnackbar).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('hides the snackbar on close but keeps the entry, so it can animate out', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;

    act(() => { view.result.current.closePendingCropDeletionSnackbar(pending.id); });

    expect(view.result.current.pendingCropDeletions).toHaveLength(1);
    expect(view.result.current.pendingCropDeletions[0].visible).toBe(false);
  });

  it('drops the entry once the undo window elapses', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    expect(view.result.current.pendingCropDeletions).toHaveLength(1);

    await act(async () => { vi.runAllTimers(); });

    expect(view.result.current.pendingCropDeletions).toHaveLength(0);
  });

  it('leaves an undone entry gone when the undo window later elapses', async () => {
    const view = setup();
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;

    await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });
    await act(async () => { vi.runAllTimers(); });

    expect(api.undelete).toHaveBeenCalledTimes(1);
    expect(view.result.current.pendingCropDeletions).toHaveLength(0);
  });

  it('selects the next surviving crop when the selected one is deleted', async () => {
    const view = setup(2);
    await deleteCrop(view, CROPS[1]);

    expect(view.updateSelectedCropId).toHaveBeenCalledWith(3, 'internal');
  });

  it('falls back to the previous crop when the deleted one was last', async () => {
    const view = setup(3);
    await deleteCrop(view, CROPS[2]);

    expect(view.updateSelectedCropId).toHaveBeenCalledWith(2, 'internal');
  });

  it('leaves the selection alone when another crop is deleted', async () => {
    const view = setup(1);
    await deleteCrop(view, CROPS[1]);

    expect(view.updateSelectedCropId).not.toHaveBeenCalled();
  });

  it('restores the selection that the delete moved away', async () => {
    const view = setup(2);
    await deleteCrop(view, CROPS[1]);
    const [pending] = view.result.current.pendingCropDeletions;
    view.updateSelectedCropId.mockClear();

    await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });

    expect(view.updateSelectedCropId).toHaveBeenCalledWith(2, 'internal');
  });

  describe('legacy group with two general crops of one species (#3013)', () => {
    const lauch = { id: 1, name: 'Lauch', variety: '', crop_species: 7, crop_display_name: 'Lauch' } as Crop;
    const porree = { id: 2, name: 'Porree', variety: '', crop_species: 7, crop_display_name: 'Lauch' } as Crop;
    const avano = { id: 3, name: 'Lauch', variety: 'Avano', crop_species: 7, crop_display_name: 'Lauch' } as Crop;
    const group = [lauch, porree, avano];

    it('deletes only the selected general crop and keeps the varieties', async () => {
      api.deletePreview.mockReturnValue(new Promise(() => {}));
      const view = setup(undefined, group);

      act(() => { view.result.current.handleDelete(porree); });

      expect(view.result.current.deleteDialogImpact).toMatchObject({
        crop_ids: [2],
        variety_count: 0,
        kept_variety_count: 1,
        ambiguous_general_group: true,
        deletes_general_crop: true,
      });
      await act(async () => { await view.result.current.handleDeleteConfirm(); });
      expect(api.del).toHaveBeenCalledWith(2, { expectedCropIds: [2] });
      expect(view.currentCrops().map((c) => c.id)).toEqual([1, 3]);

      const [pending] = view.result.current.pendingCropDeletions;
      await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });
      expect(api.undelete).toHaveBeenCalledWith(2);
      expect(view.currentCrops().map((c) => c.id)).toEqual([1, 2, 3]);
    });

    it('refetches the kept varieties when their inheritance source is deleted, and after undo', async () => {
      api.deletePreview.mockResolvedValue({
        data: {
          crop_ids: [1],
          varieties: [],
          variety_count: 0,
          kept_variety_count: 1,
          inheritance_source: { id: 2, name: 'Porree' },
          inherited_values_change: true,
          planning_data_count: 0,
          deletes_general_crop: true,
          group_without_general: false,
          ambiguous_general_group: true,
        },
      });
      const view = setup(undefined, group);

      await act(async () => { view.result.current.handleDelete(lauch); });
      expect(view.result.current.deleteDialogImpact?.inheritance_source).toEqual({ id: 2, name: 'Porree' });
      await act(async () => { await view.result.current.handleDeleteConfirm(); });
      expect(api.del).toHaveBeenCalledWith(1, { expectedCropIds: [1] });
      expect(view.reloadCrops).toHaveBeenCalledTimes(1);

      const [pending] = view.result.current.pendingCropDeletions;
      await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });
      expect(api.undelete).toHaveBeenCalledWith(1);
      expect(view.reloadCrops).toHaveBeenCalledTimes(2);
    });

    it('does not refetch when the inheritance source stays', async () => {
      api.deletePreview.mockResolvedValue({
        data: {
          crop_ids: [2],
          varieties: [],
          variety_count: 0,
          kept_variety_count: 1,
          inheritance_source: null,
          inherited_values_change: false,
          planning_data_count: 0,
          deletes_general_crop: true,
          group_without_general: false,
          ambiguous_general_group: true,
        },
      });
      const view = setup(undefined, group);

      await act(async () => { view.result.current.handleDelete(porree); });
      await act(async () => { await view.result.current.handleDeleteConfirm(); });
      const [pending] = view.result.current.pendingCropDeletions;
      await act(async () => { await view.result.current.undoPendingCropDeletion(pending.id); });

      expect(api.undelete).toHaveBeenCalledWith(2);
      expect(view.reloadCrops).not.toHaveBeenCalled();
    });

    it('still deletes the whole group with its only general crop', () => {
      api.deletePreview.mockReturnValue(new Promise(() => {}));
      const view = setup(undefined, [lauch, avano]);

      act(() => { view.result.current.handleDelete(lauch); });

      expect(view.result.current.deleteDialogImpact).toMatchObject({
        crop_ids: [1, 3],
        variety_count: 1,
        kept_variety_count: 0,
        ambiguous_general_group: false,
      });
    });

    it('names a general crop by its stored name when another one shows the same name', () => {
      expect(getDeleteDialogCropName(porree, group)).toBe('Porree');
      expect(getDeleteDialogCropName(lauch, group)).toBe('Lauch');
      expect(getDeleteDialogCropName({ ...porree, crop_display_name: 'Lauch' }, [porree, avano])).toBe('Lauch');
    });

    it('sends preview_token, keeps dialog open with refreshed preview on 409, and retries with new token (#3029)', async () => {
      const stalePreview = {
        crop_ids: [2],
        varieties: [],
        variety_count: 0,
        kept_variety_count: 1,
        inheritance_source: null,
        inherited_values_change: false,
        planning_data_count: 0,
        deletes_general_crop: true,
        group_without_general: false,
        ambiguous_general_group: true,
        preview_token: 'tok-stale',
      };
      const freshPreview = {
        ...stalePreview,
        crop_ids: [2, 3],
        varieties: [{ id: 3, name: 'Avano' }],
        variety_count: 1,
        kept_variety_count: 0,
        ambiguous_general_group: false,
        preview_token: 'tok-fresh',
      };
      api.deletePreview.mockResolvedValue({ data: stalePreview });
      api.del
        .mockRejectedValueOnce({
          response: {
            status: 409,
            data: { code: 'crop_delete_preview_changed', preview: freshPreview },
          },
        })
        .mockResolvedValueOnce({ data: {} });

      const view = setup(undefined, group);
      await act(async () => { view.result.current.handleDelete(porree); });
      await act(async () => { await view.result.current.handleDeleteConfirm(); });

      expect(api.del).toHaveBeenNthCalledWith(1, 2, { previewToken: 'tok-stale' });
      expect(view.result.current.pendingCropDeletions).toHaveLength(0);
      expect(view.result.current.deleteDialogCrop?.id).toBe(2);
      expect(view.result.current.deleteDialogImpact).toEqual({ ...freshPreview, loading: false });
      expect(view.reloadCrops).toHaveBeenCalledTimes(1);
      expect(view.showSnackbar).toHaveBeenCalledWith('messages.deletePreviewChanged', 'error');

      await act(async () => { await view.result.current.handleDeleteConfirm(); });
      expect(api.del).toHaveBeenNthCalledWith(2, 2, { previewToken: 'tok-fresh' });
      expect(view.currentCrops().map((c) => c.id)).toEqual([1]);
    });
  });
});
