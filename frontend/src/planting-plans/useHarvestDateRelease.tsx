import { useState, type ReactNode } from 'react';
import { DeleteUndoSnackbar } from '../components/data-grid/DeleteUndoSnackbar';
import { extractApiErrorMessage } from '../api/errors';
import { useTranslation } from '../i18n';
import type { PlannedHarvestField } from './plantingPlanActualDates';

interface ReleasedHarvestDate {
  planId: number;
  field: PlannedHarvestField;
  previous: string;
}

interface HarvestDateReleaseOptions {
  /** Saves the date; null lets it be calculated again. */
  save: (planId: number, field: PlannedHarvestField, value: string | null) => Promise<void>;
  onError: (message: string) => void;
  /** Returns the keyboard to the cell whose button or message has gone. */
  focusCell: (planId: number, field: PlannedHarvestField) => void;
}

/** "Calculate again" for a fixed harvest date, with one step of undo (#3371). */
export function useHarvestDateRelease({ save, onError, focusCell }: HarvestDateReleaseOptions): {
  release: (planId: number, field: PlannedHarvestField, previous: string) => Promise<void>;
  snackbar: ReactNode;
} {
  const { t } = useTranslation(['plantingPlans', 'common']);
  const [released, setReleased] = useState<ReleasedHarvestDate | null>(null);

  const apply = async (planId: number, field: PlannedHarvestField, value: string | null): Promise<boolean> => {
    try {
      await save(planId, field, value);
      return true;
    } catch (error) {
      onError(extractApiErrorMessage(error, t, t('plantingPlans:plannedHarvest.saveFailed')));
      return false;
    } finally {
      focusCell(planId, field);
    }
  };

  const release = async (planId: number, field: PlannedHarvestField, previous: string): Promise<void> => {
    setReleased(null);
    if (await apply(planId, field, null)) setReleased({ planId, field, previous });
  };

  const undo = (): void => {
    if (!released) return;
    setReleased(null);
    void apply(released.planId, released.field, released.previous);
  };

  return {
    release,
    snackbar: (
      <DeleteUndoSnackbar
        open={released !== null}
        testId="harvest-release-snackbar"
        message={released
          ? t(released.field === 'harvest_date'
            ? 'plantingPlans:plannedHarvest.releasedStart' : 'plantingPlans:plannedHarvest.releasedEnd')
          : ''}
        undoLabel={t('common:actions.undo')}
        onClose={() => setReleased(null)}
        onUndo={undo}
      />
    ),
  };
}
