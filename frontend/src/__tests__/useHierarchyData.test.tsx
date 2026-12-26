import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const { locationListMock, fieldListMock, bedListMock } = vi.hoisted(() => ({
  locationListMock: vi.fn(),
  fieldListMock: vi.fn(),
  bedListMock: vi.fn(),
}));

vi.mock('../api/api', () => ({
  // listAll mirrors whatever list() is mocked to resolve, unwrapped —
  // useHierarchyData uses listAll (not list) to fetch every page.
  locationAPI: { list: locationListMock, listAll: async () => (await locationListMock()).data },
  fieldAPI: { list: fieldListMock, listAll: async () => (await fieldListMock()).data },
  bedAPI: { list: bedListMock, listAll: async () => (await bedListMock()).data },
}));

import { useHierarchyData } from '../components/hierarchy/hooks/useHierarchyData';
const { translateRef } = vi.hoisted(() => ({
  translateRef: {
    current: (key: string) => (key === 'errors.load' ? 'Fehler beim Laden der Daten' : key),
  },
}));
vi.mock('../i18n', () => ({
  useTranslation: () => ({ t: translateRef.current }),
}));

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

describe('useHierarchyData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads and filters data on mount', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Nord' }, { name: 'x' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 2, name: 'Feld', location: 1 }, { name: 'x' }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 3, name: 'Beet', field: 2 }, { name: 'x' }] } });

    const { result } = renderHook(() => useHierarchyData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBe('');
      expect(result.current.locations).toEqual([{ id: 1, name: 'Nord' }]);
      expect(result.current.fields).toEqual([{ id: 2, name: 'Feld', location: 1 }]);
      expect(result.current.beds).toEqual([{ id: 3, name: 'Beet', field: 2 }]);
    });
  });

  it('uses the dated parent and keeps historical reference rows while hiding unavailable subtrees', async () => {
    locationListMock.mockResolvedValue({ data: { results: [
      { id: 1, name: 'Saisongarten' },
      { id: 2, name: 'Planungsgarten', geometry: { status: 'not_yet_available', next_effective_from: '2027-01-01' } },
    ] } });
    fieldListMock.mockResolvedValue({ data: { results: [
      { id: 10, name: 'Frühere Parzelle', location: 2, geometry: { status: 'unknown', parent_id: 1 } },
      { id: 11, name: 'Spätere Parzelle', location: 2, geometry: { status: 'unknown' } },
    ] } });
    bedListMock.mockResolvedValue({ data: { results: [
      { id: 100, name: 'Frühes Beet', field: 10, geometry: { status: 'unknown' } },
      { id: 101, name: 'Planbeet', field: 11 },
      { id: 102, name: 'Entferntes Beet', field: 10, geometry: { status: 'retired' } },
    ] } });
    const { result } = renderHook(() => useHierarchyData());
    await waitFor(() => expect(result.current.hasLoaded).toBe(true));
    expect(result.current.locations.map(row => row.id)).toEqual([1]);
    expect(result.current.fields).toEqual([expect.objectContaining({ id: 10, location: 1 })]);
    expect(result.current.beds.map(row => row.id)).toEqual([100]);
    expect(result.current.unavailable.get('bed:101')).toMatchObject({
      status: 'not_yet_available', next_effective_from: '2027-01-01',
    });

    act(() => result.current.applyRemoval({
      kind: 'field', batch_id: 7, name: 'Frühere Parzelle', count: 1, season_label: '',
      targets: [{ id: 10, name: 'Frühere Parzelle', outcome: 'delete' }],
    }));
    expect(result.current.fields).toEqual([]);
    expect(result.current.beds).toEqual([]);
  });

  it('sets error on failed fetch and supports manual fetchData', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    locationListMock.mockRejectedValueOnce(new Error('boom'));
    fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });

    const { result } = renderHook(() => useHierarchyData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.error).toBe('Fehler beim Laden der Daten');
      expect(result.current.hasCurrentSeasonData).toBe(false);
    });

    locationListMock.mockResolvedValueOnce({ data: { results: [{ id: 1, name: 'N' }] } });
    fieldListMock.mockResolvedValueOnce({ data: { results: [{ id: 2, name: 'F', location: 1 }] } });
    bedListMock.mockResolvedValueOnce({ data: { results: [{ id: 3, name: 'B', field: 2 }] } });

    await result.current.fetchData();

    await waitFor(() => {
      expect(result.current.error).toBe('');
      expect(result.current.hasCurrentSeasonData).toBe(true);
      expect(result.current.locations).toEqual([{ id: 1, name: 'N' }]);
    });
    locationListMock.mockRejectedValueOnce(new Error('Refresh failed'));
    await act(() => result.current.fetchData({ showLoading: false }));
    expect(result.current.error).toBe('Fehler beim Laden der Daten');
    expect(result.current.hasCurrentSeasonData).toBe(true);
    expect(result.current.locations).toEqual([{ id: 1, name: 'N' }]);
  });

  it('keeps temporary field rows when persisted data is refreshed', async () => {
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Nord' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 2, name: 'Feld', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });

    const { result } = renderHook(() => useHierarchyData());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
      expect(result.current.fields).toEqual([{ id: 2, name: 'Feld', location: 1 }]);
    });

    act(() => {
      result.current.setFields((currentFields) => [
        { id: -1, name: '', location: 1 },
        ...currentFields,
      ]);
    });

    locationListMock.mockResolvedValueOnce({ data: { results: [{ id: 1, name: 'Nord' }] } });
    fieldListMock.mockResolvedValueOnce({ data: { results: [{ id: 2, name: 'Feld', location: 1 }] } });
    bedListMock.mockResolvedValueOnce({ data: { results: [] } });

    await result.current.fetchData();

    await waitFor(() => {
      expect(result.current.fields).toEqual([
        { id: -1, name: '', location: 1 },
        { id: 2, name: 'Feld', location: 1 },
      ]);
    });
  });

  it('ignores stale fetch responses after a newer background refresh starts', async () => {
    const firstLocations = createDeferred<{ data: { results: Array<{ id: number; name: string }> } }>();
    const firstFields = createDeferred<{ data: { results: Array<{ id: number; name: string; location: number }> } }>();
    const firstBeds = createDeferred<{ data: { results: never[] } }>();

    locationListMock.mockReturnValueOnce(firstLocations.promise);
    fieldListMock.mockReturnValueOnce(firstFields.promise);
    bedListMock.mockReturnValueOnce(firstBeds.promise);

    const { result } = renderHook(() => useHierarchyData());

    const secondLocations = createDeferred<{ data: { results: Array<{ id: number; name: string }> } }>();
    const secondFields = createDeferred<{ data: { results: Array<{ id: number; name: string; location: number }> } }>();
    const secondBeds = createDeferred<{ data: { results: never[] } }>();
    locationListMock.mockReturnValueOnce(secondLocations.promise);
    fieldListMock.mockReturnValueOnce(secondFields.promise);
    bedListMock.mockReturnValueOnce(secondBeds.promise);

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.fetchData({ showLoading: false });
    });

    await act(async () => {
      secondLocations.resolve({ data: { results: [{ id: 1, name: 'Nord' }] } });
      secondFields.resolve({ data: { results: [{ id: 5, name: 'Neue Parzelle', location: 1 }] } });
      secondBeds.resolve({ data: { results: [] } });
      await refreshPromise;
    });

    expect(result.current.fields).toEqual([{ id: 5, name: 'Neue Parzelle', location: 1 }]);

    await act(async () => {
      firstLocations.resolve({ data: { results: [{ id: 1, name: 'Nord' }] } });
      firstFields.resolve({ data: { results: [] } });
      firstBeds.resolve({ data: { results: [] } });
      await Promise.resolve();
    });

    expect(result.current.fields).toEqual([{ id: 5, name: 'Neue Parzelle', location: 1 }]);
  });

  it('does not refetch when useTranslation returns a new t function reference (#2136)', async () => {
    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Nord' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [] } });
    bedListMock.mockResolvedValue({ data: { results: [] } });

    const { result, rerender } = renderHook(() => useHierarchyData());
    await waitFor(() => expect(result.current.hasLoaded).toBe(true));
    expect(locationListMock).toHaveBeenCalledTimes(1);

    translateRef.current = (key: string) => (key === 'errors.load' ? 'Load error' : key);
    rerender();
    await act(async () => { await Promise.resolve(); });

    expect(locationListMock).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);
    expect(result.current.hasCurrentSeasonData).toBe(true);
    translateRef.current = (key: string) => (key === 'errors.load' ? 'Fehler beim Laden der Daten' : key);
  });

  it('keeps an existing error when preserveError is true and still surfaces real load errors (#3099)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);

    locationListMock.mockResolvedValue({ data: { results: [{ id: 1, name: 'Nord' }] } });
    fieldListMock.mockResolvedValue({ data: { results: [{ id: 10, name: 'Parzelle A', location: 1 }] } });
    bedListMock.mockResolvedValue({ data: { results: [{ id: 100, name: 'Beet 1', field: 10 }] } });

    const { result } = renderHook(() => useHierarchyData());
    await waitFor(() => expect(result.current.hasLoaded).toBe(true));

    const duplicateError = 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.';
    act(() => {
      result.current.setError(duplicateError);
    });
    expect(result.current.error).toBe(duplicateError);

    bedListMock.mockResolvedValueOnce({
      data: {
        results: [
          { id: 100, name: 'Beet 1', field: 10 },
          { id: 101, name: 'Beet 2', field: 10 },
        ],
      },
    });
    await act(() => result.current.fetchData({ showLoading: false, preserveError: true }));
    expect(result.current.beds.map(bed => bed.name)).toEqual(['Beet 1', 'Beet 2']);
    expect(result.current.error).toBe(duplicateError);

    locationListMock.mockRejectedValueOnce(new Error('Refresh failed'));
    await act(() => result.current.fetchData({ showLoading: false, preserveError: true }));
    expect(result.current.error).toBe('Fehler beim Laden der Daten');

    await act(() => result.current.fetchData({ showLoading: false }));
    expect(result.current.error).toBe('');
  });
});
