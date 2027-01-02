/**
 * Custom hook for bed operations (CRUD)
 */

import { pickInlineSiteConditions } from '../utils/siteConditions';
import { useCallback, useRef, useState } from 'react';
import { bedAPI, type Bed, type BulkBedCreatePayload } from '../../../api/api';
import { extractApiErrorMessage, isAreaContainmentError, isAreaNameTakenError } from '../../../api/errors';
import type { TFunction } from 'i18next';
import { confirmAction } from '../../../utils/confirmAction';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import type { HierarchyRow } from '../utils/types';
import { matchesHierarchyRowPrefill } from '../utils/hierarchyRowDraft';
import { GROWING_AREA_UNDONE_EVENT } from './useHierarchyData';
import { isGeometryChangeCancelled, retireInsteadOfDelete } from '../geometryChange/geometryChangeBridge';

/** Values a new bed row starts with ("Beet hinzufügen" after an existing bed). */
export type BedPrefill = Pick<Bed, 'name' | 'length_m' | 'width_m'>;

/** The rule's own message for a taken name or a bed larger than its field, else the generic one. */
function saveBedError(err: unknown, t: TFunction): string {
  const generic = t('errors.saveBed');
  return isAreaContainmentError(err) || isAreaNameTakenError(err)
    ? extractApiErrorMessage(err, t, generic, 'area_save') : generic;
}

export function useBedOperations(
  setBeds: React.Dispatch<React.SetStateAction<Bed[]>>,
  setError: (error: string) => void,
  t: TFunction
) {
  const [pendingEditRow, setPendingEditRow] = useState<number | null>(null);
  const isDuplicatingRef = useRef(false);
  const draftPrefillsRef = useRef(new Map<number, BedPrefill>());

  const addBed = useCallback((fieldId: number, prefill?: BedPrefill): number => {
    const newBedId = -Date.now();
    const newBed: Bed = {
      id: newBedId,
      name: '',
      field: fieldId,
      area_sqm: undefined,
      notes: '',
    };
    if (prefill) {
      draftPrefillsRef.current.set(newBedId, prefill);
      newBed.name = prefill.name;
      newBed.length_m = prefill.length_m ?? null;
      newBed.width_m = prefill.width_m ?? null;
    }

    // Add temporary bed to beds state
    setBeds((prevBeds) => [newBed, ...prevBeds]);

    // Return the ID for setting edit mode
    return newBedId;
  }, [setBeds]);

  /** A prefilled new bed row the user has not changed yet (Escape drops it like an empty one). */
  const isUntouchedPrefilledDraft = useCallback((row: HierarchyRow): boolean => {
    const prefill = typeof row.id === 'number' ? draftPrefillsRef.current.get(row.id) : undefined;
    return prefill !== undefined && matchesHierarchyRowPrefill(row, prefill);
  }, []);

  const saveBed = useCallback(async (bedData: Partial<Bed> & { id: number; field: number }): Promise<Bed> => {
    const isNew = bedData.id < 0;

    try {
      const payload = {
        name: bedData.name || '',
        field: bedData.field,
        area_sqm: bedData.area_sqm,
        length_m: bedData.length_m ?? null,
        width_m: bedData.width_m ?? null,
        notes: bedData.notes || '',
        ...pickInlineSiteConditions(bedData),
      };

      if (isNew) {
        // Create new bed
        const response = await bedAPI.create(payload);
        setError('');
        draftPrefillsRef.current.delete(bedData.id);
        
        // Remove temporary bed and add saved bed to state
        setBeds((prevBeds) => {
          const filteredBeds = prevBeds.filter(b => b.id !== bedData.id);
          return [response.data, ...filteredBeds];
        });
        
        return response.data;
      } else {
        // Update existing bed
        const response = await bedAPI.update(bedData.id, payload);
        setError('');
        
        // Update bed in state
        setBeds((prevBeds) => 
          prevBeds.map(b => b.id === bedData.id ? response.data : b)
        );
        
        return response.data;
      }
    } catch (err) {
      // The caller says that the measurements stayed as they were.
      if (!isGeometryChangeCancelled(err)) {
        setError(saveBedError(err, t));
        console.error('Error saving bed:', err);
      }
      throw err;
    }
  }, [setBeds, setError, t]);

  /**
   * Creates a copy of `source` right away: only length, width and the
   * structured site conditions are copied (no notes, descriptive texts,
   * planting plans or layout), under the given unique name. The
   * backend derives the area from the dimensions. Returns null without
   * creating anything while a previous duplicate is still being saved (e.g.
   * a held Ctrl+D), since both would compute the same next name.
   */
  const duplicateBed = async (source: Bed, name: string): Promise<Bed | null> => {
    if (isDuplicatingRef.current) {
      return null;
    }
    isDuplicatingRef.current = true;
    try {
      const response = await bedAPI.create({
        name,
        field: source.field,
        length_m: source.length_m ?? null,
        width_m: source.width_m ?? null,
        // Structured conditions describe the spot, like the dimensions (#1075).
        light_condition: source.light_condition ?? null,
        soil_moisture: source.soil_moisture ?? null,
        irrigation: source.irrigation ?? null,
        soil_type: source.soil_type ?? null,
        notes: '',
      });
      setError('');
      setBeds((prevBeds) => [response.data, ...prevBeds]);
      return response.data;
    } catch (err) {
      setError(saveBedError(err, t));
      console.error('Error duplicating bed:', err);
      throw err;
    } finally {
      isDuplicatingRef.current = false;
    }
  };

  /** Creates a series of beds in one request; all or none are saved. */
  const bulkCreateBeds = async (payload: BulkBedCreatePayload): Promise<Bed[]> => {
    const response = await bedAPI.bulkCreate(payload);
    setError('');
    setBeds((prevBeds) => [...response.data, ...prevBeds]);
    const token = response.headers?.['x-bulk-bed-undo'];
    const createdIds = new Set(response.data.map(bed => bed.id));
    showGlobalSnackbar({
      message: t('dialogs.bulkCreateBeds.created', { count: response.data.length }),
      severity: 'success',
      ...(typeof token === 'string' ? {
        actionLabel: t('common:actions.undo'),
        onAction: async () => {
          try {
            await bedAPI.undoBulkCreate(token);
            setBeds(previous => previous.filter(bed => !createdIds.has(bed.id)));
            window.dispatchEvent(new Event(GROWING_AREA_UNDONE_EVENT));
          } catch {
            showGlobalSnackbar({ message: t('dialogs.bulkCreateBeds.undoError'), severity: 'error' });
          }
        },
      } : {}),
    });
    return response.data;
  };

  const deleteBed = async (bedId: number): Promise<void> => {
    if (!confirmAction(t('confirm.deleteBed'))) return;

    if (bedId < 0) {
      // Remove unsaved bed from state
      setBeds((prevBeds) => prevBeds.filter((bed) => bed.id !== bedId));
      return;
    }

    try {
      await bedAPI.delete(bedId);
      // Remove bed from state
      setBeds((prevBeds) => prevBeds.filter((bed) => bed.id !== bedId));
      setError('');
    } catch (err) {
      if (await retireInsteadOfDelete(err) !== null) {
        setError('');
        return;
      }
      setError(t('errors.deleteBed'));
      console.error('Error deleting bed:', err);
      throw err;
    }
  };

  return {
    addBed,
    isUntouchedPrefilledDraft,
    saveBed,
    duplicateBed,
    bulkCreateBeds,
    deleteBed,
    pendingEditRow,
    setPendingEditRow,
  };
}
