import { useCallback, useRef, useState } from 'react';

import { seedDemandAPI } from '../api/api';
import type { SeedDemand } from '../api/types';

interface RowsState {
  rows: SeedDemand[];
  /** Per crop, the number of the request that produced its row. */
  versions: ReadonlyMap<number, number>;
}

/** Applies a list response, never replacing a row by data of an older request. */
export function applySeedDemandResponse(
  state: RowsState,
  results: SeedDemand[],
  request: number,
  onlyCropId?: number,
): RowsState {
  const isNewer = (cropId: number): boolean => (state.versions.get(cropId) ?? 0) < request;
  const versions = new Map(state.versions);
  if (onlyCropId !== undefined) {
    const next = results.find((row) => row.crop_id === onlyCropId);
    if (!next || !isNewer(onlyCropId)) return state;
    versions.set(onlyCropId, request);
    return { rows: state.rows.map((row) => (row.crop_id === onlyCropId ? next : row)), versions };
  }
  const previous = new Map(state.rows.map((row) => [row.crop_id, row]));
  const rows = results.map((row) => {
    if (!isNewer(row.crop_id)) return previous.get(row.crop_id) ?? row;
    versions.set(row.crop_id, request);
    return row;
  });
  return { rows, versions };
}

export type SupplierChangeResult = 'saved' | 'saveFailed' | 'reloadFailed';

/** The seed-demand rows and the per-row saving of their supplier selection. */
export function useSeedDemandRows() {
  const [state, setState] = useState<RowsState>(() => ({ rows: [], versions: new Map() }));
  const [pendingSuppliers, setPendingSuppliers] = useState<ReadonlyMap<number, number | null>>(() => new Map());
  const requestRef = useRef(0);
  const savingRef = useRef(new Set<number>());

  const fetchRows = useCallback(async (onlyCropId?: number): Promise<void> => {
    requestRef.current += 1;
    const request = requestRef.current;
    const response = await seedDemandAPI.list();
    setState((previous) => applySeedDemandResponse(previous, response.data.results ?? [], request, onlyCropId));
  }, []);

  /** Saves one row's selection; `null` while that row is already saving. */
  const saveSupplier = useCallback(async (
    cropId: number,
    supplierId: number | null,
  ): Promise<SupplierChangeResult | null> => {
    if (savingRef.current.has(cropId)) return null;
    savingRef.current.add(cropId);
    setPendingSuppliers((previous) => new Map(previous).set(cropId, supplierId));
    try {
      try {
        await seedDemandAPI.saveSupplierSelection(cropId, supplierId);
      } catch {
        return 'saveFailed';
      }
      try {
        await fetchRows(cropId);
      } catch {
        return 'reloadFailed';
      }
      return 'saved';
    } finally {
      savingRef.current.delete(cropId);
      setPendingSuppliers((previous) => {
        const next = new Map(previous);
        next.delete(cropId);
        return next;
      });
    }
  }, [fetchRows]);

  return { rows: state.rows, fetchRows, saveSupplier, pendingSuppliers };
}
