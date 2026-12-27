import { act, renderHook, waitFor } from '@testing-library/react';
import { useCallback, useState, type ReactNode } from 'react';
import { BrowserRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { installOverlayHistoryPopstateGuard } from '../hooks/overlayHistoryPopstate';
import { useOverlayHistory } from '../hooks/useOverlayHistory';
import { SELECTED_CROP_STORAGE_KEY } from '../pages/cropsPageUtils';
import { useSelectedCropSync } from '../pages/useSelectedCropSync';

// Mirrors main.tsx: install the guard before mounting BrowserRouter so overlay
// popstate handling runs before React Router's own AT_TARGET window listener.
installOverlayHistoryPopstateGuard();

const CROPS_PATH = '/app/crops';

function settleHistory(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 25);
  });
}

function browserUrl(): string {
  return `${window.location.pathname}${window.location.search}`;
}

function setup(initialUrl = `${CROPS_PATH}?cropId=1672`) {
  window.history.replaceState({ usr: null, key: 'initial', idx: 0 }, '', initialUrl);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BrowserRouter>{children}</BrowserRouter>
  );

  return renderHook(() => {
    const location = useLocation();
    const cropSync = useSelectedCropSync();
    const [dialogOpen, setDialogOpen] = useState(false);
    const [detailOpen, setDetailOpen] = useState(false);

    const closeDialog = useCallback((): void => {
      setDetailOpen(false);
      setDialogOpen(false);
    }, []);
    const closeDetail = useCallback((): void => {
      setDetailOpen(false);
    }, []);

    useOverlayHistory({
      open: dialogOpen,
      onClose: closeDialog,
      historyKey: 'openFarmPlannerPublicCropLibrary',
    });
    useOverlayHistory({
      open: dialogOpen && detailOpen,
      onClose: closeDetail,
      historyKey: 'openFarmPlannerPublicCropLibraryDetail',
    });

    return {
      ...cropSync,
      location,
      dialogOpen,
      detailOpen,
      openDialog: () => setDialogOpen(true),
      openDetail: () => setDetailOpen(true),
      closeDialog,
    };
  }, { wrapper });
}

describe('useSelectedCropSync with useOverlayHistory', () => {
  beforeEach(async () => {
    await settleHistory();
    window.localStorage.clear();
  });

  afterEach(async () => {
    await settleHistory();
    window.localStorage.clear();
  });

  it('keeps the imported crop in state, URL, and localStorage when Cancel closes the dialog', async () => {
    const { result } = setup(`${CROPS_PATH}?cropId=1672`);
    await waitFor(() => expect(result.current.selectedCropId).toBe(1672));

    act(() => result.current.openDialog());
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibrary'));

    act(() => result.current.openDetail());
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibraryDetail'));

    act(() => result.current.updateSelectedCropId(1674, 'internal'));
    await waitFor(() => {
      expect(result.current.selectedCropId).toBe(1674);
      expect(result.current.location.search).toBe('?cropId=1674');
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    });

    // Cancel ("Abbrechen") closes both the detail step and the dialog together.
    act(() => result.current.closeDialog());
    await waitFor(() => {
      expect(result.current.dialogOpen).toBe(false);
      expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibrary');
      expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibraryDetail');
    });
    await settleHistory();

    expect(result.current.selectedCropId).toBe(1674);
    expect(result.current.location.search).toBe('?cropId=1674');
    expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('1674');
  });

  it('keeps the imported crop when the close button dismisses a single-step dialog', async () => {
    const { result } = setup(`${CROPS_PATH}?cropId=1672`);
    await waitFor(() => expect(result.current.selectedCropId).toBe(1672));

    act(() => result.current.openDialog());
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibrary'));

    act(() => result.current.updateSelectedCropId(1674, 'internal'));
    await waitFor(() => {
      expect(result.current.selectedCropId).toBe(1674);
      expect(result.current.location.search).toBe('?cropId=1674');
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    });

    act(() => result.current.closeDialog());
    await waitFor(() => {
      expect(result.current.dialogOpen).toBe(false);
      expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibrary');
    });
    await settleHistory();

    expect(result.current.selectedCropId).toBe(1674);
    expect(result.current.location.search).toBe('?cropId=1674');
    expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('1674');
  });

  it('keeps the imported crop in state, URL, and localStorage when Back unwinds detail step and dialog', async () => {
    const { result } = setup(`${CROPS_PATH}?cropId=1672`);
    await waitFor(() => expect(result.current.selectedCropId).toBe(1672));

    act(() => result.current.openDialog());
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibrary'));

    act(() => result.current.openDetail());
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibraryDetail'));

    act(() => result.current.updateSelectedCropId(1674, 'internal'));
    await waitFor(() => {
      expect(result.current.selectedCropId).toBe(1674);
      expect(result.current.location.search).toBe('?cropId=1674');
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    });

    // First Back leaves the detail step and returns to the results list.
    act(() => window.history.back());
    await waitFor(() => {
      expect(result.current.detailOpen).toBe(false);
      expect(result.current.dialogOpen).toBe(true);
      expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibraryDetail');
      expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibrary');
    });
    await settleHistory();

    expect(result.current.selectedCropId).toBe(1674);
    expect(result.current.location.search).toBe('?cropId=1674');
    expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('1674');

    // Second Back closes the dialog.
    act(() => window.history.back());
    await waitFor(() => {
      expect(result.current.dialogOpen).toBe(false);
      expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibrary');
    });
    await settleHistory();

    expect(result.current.selectedCropId).toBe(1674);
    expect(result.current.location.search).toBe('?cropId=1674');
    expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=1674`);
    expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('1674');
  });

  it('still switches selection on real Back and Forward navigation between pushed crops', async () => {
    const { result } = setup(`${CROPS_PATH}?cropId=101`);
    await waitFor(() => expect(result.current.selectedCropId).toBe(101));

    act(() => result.current.updateSelectedCropId(202, 'internal', 'push'));
    await waitFor(() => {
      expect(result.current.selectedCropId).toBe(202);
      expect(result.current.location.search).toBe('?cropId=202');
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=202`);
    });

    act(() => window.history.back());
    await waitFor(() => {
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=101`);
      expect(result.current.location.search).toBe('?cropId=101');
      expect(result.current.selectedCropId).toBe(101);
      expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('101');
    });

    act(() => window.history.forward());
    await waitFor(() => {
      expect(browserUrl()).toBe(`${CROPS_PATH}?cropId=202`);
      expect(result.current.location.search).toBe('?cropId=202');
      expect(result.current.selectedCropId).toBe(202);
      expect(window.localStorage.getItem(SELECTED_CROP_STORAGE_KEY)).toBe('202');
    });
  });
});
