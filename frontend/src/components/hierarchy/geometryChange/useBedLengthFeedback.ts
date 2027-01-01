import { isAxiosError } from 'axios';
import { useCallback } from 'react';
import { cropAPI, growingAreaGeometryAPI } from '../../../api/api';
import type { BedLengthChange } from '../../../api/types';
import { useMeasurements } from '../../../hooks/useMeasurements';
import { useTranslation } from '../../../i18n';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';
import { DELETE_UNDO_DURATION_MS } from '../../data-grid/DeleteUndoSnackbar';
import { GROWING_AREA_UNDONE_EVENT } from '../hooks/useHierarchyData';

const BED_LENGTH_KEYS = {
  pending: 'hierarchy:geometryChange.beds.pending',
  pendingTo: 'hierarchy:geometryChange.beds.pendingTo',
  saved: 'hierarchy:geometryChange.beds.saved',
  savedTo: 'hierarchy:geometryChange.beds.savedTo',
} as const;
const UNDO_ERROR_KEYS: Record<string, string> = {
  geometry_undo_done: 'hierarchy:geometryChange.errors.geometry_undo_done',
  geometry_undo_changed: 'hierarchy:geometryChange.errors.geometry_undo_changed',
  geometry_undo_blocked: 'hierarchy:geometryChange.errors.geometry_undo_blocked',
};

/** Makes every mounted list of growing areas load again without losing unsaved rows. */
const refreshAreas = () => window.dispatchEvent(new Event(GROWING_AREA_UNDONE_EVENT));

/**
 * Names the beds that changed with the length of their parcel and offers the way back:
 * undo for a shorter parcel, only the beds for a longer one (#3358).
 */
export function useBedLengthFeedback(canUndo: boolean) {
  const { t } = useTranslation(['hierarchy', 'common', 'fields']);
  const measurements = useMeasurements();

  const length = useCallback((value: number) => (
    measurements.number(value, 'length', { maximumFractionDigits: 2 })
  ), [measurements]);

  const describeBeds = useCallback((beds: BedLengthChange, state: 'pending' | 'saved') => {
    const values = {
      count: beds.count, formatted: formatLocalizedNumber(beds.count, measurements.locale),
      to: length(beds.length_m), unit: measurements.unit('length'),
    };
    if (beds.previous_length_m === null) return t(BED_LENGTH_KEYS[`${state}To`], values);
    return t(BED_LENGTH_KEYS[state], { ...values, from: length(beds.previous_length_m) });
  }, [length, measurements, t]);

  const offerAction = useCallback((
    message: string, actionLabel: string, action: () => Promise<unknown>, done: string,
  ) => {
    const show = (text: string, severity: 'success' | 'error') => showGlobalSnackbar({
      message: text, severity, actionLabel, onAction: run, autoHideDuration: DELETE_UNDO_DURATION_MS,
    });
    async function run(): Promise<void> {
      try {
        await action();
      } catch (error) {
        const response = isAxiosError(error) ? error.response : undefined;
        if (!response || response.status >= 500) {
          show(t('fields:graphical.committedUndo.unconfirmed'), 'error');
          return;
        }
        const code = String((response.data as { code?: unknown } | undefined)?.code ?? '');
        const alreadyDone = code === 'geometry_undo_done';
        refreshAreas();
        showGlobalSnackbar({
          severity: alreadyDone ? 'info' : 'error',
          message: t(UNDO_ERROR_KEYS[code] ?? 'fields:graphical.committedUndo.failed'),
        });
        return;
      }
      refreshAreas();
      showGlobalSnackbar({ severity: 'success', message: done });
    }
    show(message, 'success');
  }, [t]);

  /**
   * Shows the one message of the save, which may start with what was saved for the parcel. A save in
   * Graphic also moved beds and is one step of its history, so it offers only undo (#3364).
   */
  const reportBeds = useCallback((beds: BedLengthChange, batchId: number, saved?: string, offerReset = true) => {
    const message = [saved, describeBeds(beds, 'saved')].filter(Boolean).join(' ');
    const earlier = beds.previous_length_m;
    refreshAreas();
    if (offerReset && earlier !== null && earlier < beds.length_m) {
      const requestId = crypto.randomUUID();
      const values = { length: length(earlier), unit: measurements.unit('length') };
      offerAction(
        message, t('hierarchy:geometryChange.beds.reset', values),
        () => growingAreaGeometryAPI.resetBeds(batchId, requestId),
        t('hierarchy:geometryChange.beds.resetDone', {
          ...values, count: beds.count, formatted: formatLocalizedNumber(beds.count, measurements.locale),
        }),
      );
    } else if (canUndo) {
      offerAction(
        message, t('common:actions.undo'),
        () => cropAPI.revertBatch(batchId), t('fields:graphical.committedUndo.undone'),
      );
    } else showGlobalSnackbar({ severity: 'success', message });
  }, [canUndo, describeBeds, length, measurements, offerAction, t]);

  return { describeBeds, reportBeds };
}
