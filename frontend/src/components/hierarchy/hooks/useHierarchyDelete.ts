import { useCallback } from 'react';
import { useOutletContext } from 'react-router';
import type { GridRowModesModel } from '@mui/x-data-grid';
import type { Bed, Field, Location as FarmLocation } from '../../../api/api';
import type { RootLayoutOutletContext } from '../../../navigation/topbarTypes';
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

  const deleteHierarchyRowWithUndo = useCallback(async (row: HierarchyRow): Promise<void> => {
    if (row.type === 'individualPlan') return;
    const targetId = { location: row.locationId, field: row.fieldId, bed: row.bedId }[row.type];
    if (typeof targetId !== 'number') return;

    const fieldIds = new Set(row.type === 'location'
      ? fields.filter(field => field.location === targetId).map(field => field.id)
      : row.type === 'field' ? [targetId] : []);
    const bedIds = new Set(row.type === 'bed' ? [targetId]
      : beds.filter(bed => fieldIds.has(bed.field)).map(bed => bed.id));

    const removeVisibleRows = () => {
      if (row.type === 'location') setLocations(items => items.filter(item => item.id !== targetId));
      if (fieldIds.size) setFields(items => items.filter(item => !fieldIds.has(item.id)));
      if (bedIds.size) setBeds(items => items.filter(item => !bedIds.has(item.id)));
      const removed = new Set<string | number | null | undefined>([
        row.id, ...[...fieldIds].map(id => `field-${id}`), ...bedIds,
      ]);
      setSelectedRowId(current => removed.has(current) ? null : current);
    };

    if (!hasPersistedEntityId(targetId)) {
      removeVisibleRows();
      rowSnapshotRef?.current.delete(String(row.id));
      setRowModesModel?.(current => {
        const next = { ...current };
        delete next[row.id];
        return next;
      });
      setDraftValidationWarning?.('');
      setError('');
      return;
    }

    const kind = row.type;
    const parentFieldId = row.fieldId ?? (kind === 'bed' ? beds.find(bed => bed.id === targetId)?.field : targetId);
    const locationId = row.locationId ?? fields.find(field => field.id === parentFieldId)?.location;
    const graphicLayout = kind === 'location' ? undefined : (signal: AbortSignal) =>
      loadListRemovalGraphicLayout({ kind, targetId, locationId, fieldId: parentFieldId, displayedSeason: season }, signal);
    const refresh = () => fetchData({ showLoading: false });
    const receipt = await requestAreaRemoval({
      kind, targets: [{ id: targetId, name: row.name ?? '' }], season, graphicLayout,
      onReconcile: refresh,
      onUndone: () => {
        setSelectedRowId(current => current ?? row.id);
      },
    });
    if (!receipt) return;
    if (receipt.targets[0]?.outcome === 'delete' || receipt.season === season) removeVisibleRows();
    setError('');
    await refresh();
  }, [
    beds, fetchData, fields, rowSnapshotRef, season, setBeds, setDraftValidationWarning, setError,
    setFields, setLocations, setRowModesModel, setSelectedRowId,
  ]);

  return { deleteHierarchyRowWithUndo };
}
