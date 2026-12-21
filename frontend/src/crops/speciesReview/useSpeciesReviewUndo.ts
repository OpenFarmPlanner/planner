import { useRef, useState } from 'react';
import { cropAPI } from '../../api/api';
import type { ImportUndoIssue } from '../../api/types';
import { useTranslation } from '../../i18n';
import { getUnconfirmedImportUndoWarnings } from '../../pages/cropsHistoryUtils';

export interface SpeciesReviewUndoTarget {
  projectId: number;
  batchId: number;
  count: number;
}

export interface SpeciesReviewUndoConfirmation {
  target: SpeciesReviewUndoTarget;
  /** Crops outside the review whose inherited values the undo changes (#2904). */
  warnings: ImportUndoIssue[];
}

interface Options {
  activeProjectId: number | null | undefined;
  loadCrops: (preservedCrop: undefined, projectId: number) => Promise<boolean>;
  showSnackbar: (message: string, severity: 'success' | 'error') => void;
}

const isActiveProject = (projectId: number) => Number(window.localStorage.getItem('activeProjectId')) === projectId;

/**
 * The Undo offered right after applying a crop species review. When the server
 * names varieties whose inherited values the undo changes, the undo waits for
 * their confirmation in a dialog instead of failing.
 */
export function useSpeciesReviewUndo({ activeProjectId, loadCrops, showSnackbar }: Options) {
  const { t } = useTranslation('crops');
  const [speciesReviewUndo, setSpeciesReviewUndo] = useState<SpeciesReviewUndoTarget | null>(null);
  const [confirmation, setConfirmation] = useState<SpeciesReviewUndoConfirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const revert = async (target: SpeciesReviewUndoTarget, confirmedCropIds: number[]) => {
    if (target.projectId !== activeProjectId || running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await cropAPI.revertBatch(target.batchId, confirmedCropIds);
      setConfirmation(null);
      if (!isActiveProject(target.projectId)) return;
      setSpeciesReviewUndo(null);
      if (await loadCrops(undefined, target.projectId)) {
        showSnackbar(t('speciesReview.undone'), 'success');
      }
    } catch (error) {
      if (!isActiveProject(target.projectId)) return;
      const warnings = getUnconfirmedImportUndoWarnings(error);
      if (warnings?.length) {
        setConfirmation({ target, warnings });
      } else {
        setConfirmation(null);
        showSnackbar(t('speciesReview.undoFailed'), 'error');
      }
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return {
    speciesReviewUndo,
    setSpeciesReviewUndo,
    undoSpeciesReview: () => speciesReviewUndo ? revert(speciesReviewUndo, []) : Promise.resolve(),
    confirmation: confirmation?.target.projectId === activeProjectId ? confirmation : null,
    busy,
    confirmUndo: () => confirmation
      ? revert(confirmation.target, confirmation.warnings.map(warning => warning.object_id))
      : Promise.resolve(),
    cancelConfirmation: () => { if (!running.current) setConfirmation(null); },
  };
}
