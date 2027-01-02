import { useCallback } from 'react';
import { useOutletContext } from 'react-router';
import type { GridRowModesModel } from '@mui/x-data-grid';
import type { Bed, Field, Location as FarmLocation } from '../../../api/api';
import type { RootLayoutOutletContext } from '../../../navigation/topbarTypes';
import type { AreaRemovalGraphicLayout } from '../../../api/types';
import { loadListRemovalGraphicLayout } from '../../../pages/graphicalRemovalLayout';
import { requestAreaRemoval } from '../geometryChange/geometryChangeBridge';
import type { HierarchyRow } from '../utils/types';
import { hasPersistedEntityId } from '../utils/hierarchyUtils';

interface UseHierarchyDeleteParams {
  fields: Field[];
  beds: Bed[];
  fetchData: (options?: { showLoading?: boolean }) => Promise<void>;
  setLocations: (updater: (prev: FarmLocation[]) => FarmLocation[]) => void;
  setFields: (updater: (prev: Field[]) => Field[]) => void;
  setBeds: (updater: (prev: Bed[]) => Bed[]) => void;
  setSelectedRowId: React.Dispatch<React.SetStateAction<string | number | null>>;
  setError: (error: string) => void;
  rowSnapshotRef?: React.MutableRefObject<Map<string, HierarchyRow>>;
  setRowModesModel?: React.Dispatch<React.SetStateAction<GridRowModesModel>>;
  setDraftValidationWarning?: (warning: string) => void;
}

export function useHierarchyDelete({
  fields, beds, fetchData, setLocations, setFields, setBeds, setSelectedRowId, setError,
  rowSnapshotRef, setRowModesModel, setDraftValidationWarning,
}: UseHierarchyDeleteParams) {
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const season = context ? context.activeSeason?.id ?? null : undefined;

  /** Removes saved areas of one kind in one checked step; true once they are removed. */
  const deleteHierarchyRowsWithUndo = useCallback(async (rows: readonly HierarchyRow[]): Promise<boolean> => {
    const kind = rows[0]?.type;
    if (!kind || kind === 'plantingPlan') return false;
    const targets = rows.flatMap((row) => {
      const id = { location: row.locationId, field: row.fieldId, bed: row.bedId }[kind];
      return typeof id === 'number' ? [{ row, id }] : [];
    });
    if (!targets.length) return false;

    const removeVisibleRows = (removedIds: ReadonlySet<number>) => {
      const fieldIds = new Set(kind === 'location'
        ? fields.filter(field => removedIds.has(field.location)).map(field => field.id)
        : kind === 'field' ? removedIds : []);
      const bedIds = new Set(kind === 'bed' ? removedIds
        : beds.filter(bed => fieldIds.has(bed.field)).map(bed => bed.id));
      if (kind === 'location') setLocations(items => items.filter(item => !removedIds.has(item.id!)));
      if (fieldIds.size) setFields(items => items.filter(item => !fieldIds.has(item.id!)));
      if (bedIds.size) setBeds(items => items.filter(item => !bedIds.has(item.id!)));
      const removed = new Set<string | number | null | undefined>([
        ...targets.filter(target => removedIds.has(target.id)).map(target => target.row.id),
        ...[...fieldIds].map(id => `field-${id}`), ...bedIds,
      ]);
      setSelectedRowId(current => removed.has(current) ? null : current);
    };

    const { row, id: targetId } = targets[0];
    if (!hasPersistedEntityId(targetId)) {
      removeVisibleRows(new Set([targetId]));
      rowSnapshotRef?.current.delete(String(row.id));
      setRowModesModel?.(current => {
        const next = { ...current };
        delete next[row.id];
        return next;
      });
      setDraftValidationWarning?.('');
      setError('');
      return true;
    }

    const parentOf = (target: { row: HierarchyRow; id: number }) => target.row.fieldId
      ?? (kind === 'bed' ? beds.find(bed => bed.id === target.id)?.field : target.id);
    const locationId = row.locationId ?? fields.find(field => field.id === parentOf(targets[0]))?.location;
    // Beds are checked per parcel, so one read per parcel covers every shown position.
    const perParent = kind === 'bed'
      ? [...new Map(targets.map(target => [parentOf(target), target])).values()] : [targets[0]];
    const graphicLayout = kind === 'location' ? undefined : async (signal: AbortSignal) => {
      const layouts: AreaRemovalGraphicLayout[] = [];
      for (const target of perParent) {
        const layout = await loadListRemovalGraphicLayout({
          kind, targetId: target.id, locationId, fieldId: parentOf(target), displayedSeason: season,
        }, signal);
        if (layout) layouts.push(layout);
      }
      if (layouts.length < 2) return layouts[0];
      if (new Set(layouts.map(layout => layout.scene_revision)).size > 1) {
        throw new Error('The Graphic layout changed while checking.');
      }
      return { ...layouts[0], inferred_positions: layouts.flatMap(layout => layout.inferred_positions) };
    };
    const refresh = () => fetchData({ showLoading: false });
    const receipt = await requestAreaRemoval({
      kind, targets: targets.map(target => ({ id: target.id, name: target.row.name ?? '' })), season, graphicLayout,
      onReconcile: refresh,
      onUndone: () => {
        setSelectedRowId(current => current ?? row.id);
      },
    });
    if (!receipt) return false;
    const removedIds = new Set(receipt.targets
      .filter(target => target.outcome === 'delete' || receipt.season === season)
      .map(target => target.id));
    if (removedIds.size) removeVisibleRows(removedIds);
    setError('');
    await refresh();
    return true;
  }, [
    beds, fetchData, fields, rowSnapshotRef, season, setBeds, setDraftValidationWarning, setError,
    setFields, setLocations, setRowModesModel, setSelectedRowId,
  ]);

  const deleteHierarchyRowWithUndo = useCallback(async (row: HierarchyRow): Promise<void> => {
    await deleteHierarchyRowsWithUndo([row]);
  }, [deleteHierarchyRowsWithUndo]);

  return { deleteHierarchyRowWithUndo, deleteHierarchyRowsWithUndo };
}
