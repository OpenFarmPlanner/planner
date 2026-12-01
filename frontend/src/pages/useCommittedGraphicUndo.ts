import { useRef, useState } from 'react';
import axios from 'axios';
import { cropAPI } from '../api/api';

export type CommittedUndoResult = 'undone' | 'alreadyUndone' | 'conflict' | 'failed' | 'busy';

const MAX_STEPS = 20;

/**
 * Ctrl/⌘+Z for changes Graphic has already saved (#1780): only the history batches whose
 * server-side undo is checked are offered, newest
 * first. Each is reverted through the same checked revert as its Undo snackbar, at most once.
 * Saved changes are never redone: replaying an old request could overwrite newer work.
 */
export function useCommittedGraphicUndo(enabled: boolean) {
  const [steps, setSteps] = useState<readonly number[]>([]);
  const reverted = useRef(new Set<number>());
  const pending = useRef(false);

  const record = (batchId: number) => {
    if (!enabled || reverted.current.has(batchId)) return;
    setSteps(current => [...current.filter(id => id !== batchId), batchId].slice(-MAX_STEPS));
  };

  const revert = async (batchId: number): Promise<CommittedUndoResult> => {
    if (reverted.current.has(batchId)) return 'alreadyUndone';
    if (pending.current) return 'busy';
    pending.current = true;
    reverted.current.add(batchId);
    try {
      await cropAPI.revertBatch(batchId);
      setSteps(current => current.filter(id => id !== batchId));
      return 'undone';
    } catch (error) {
      reverted.current.delete(batchId);
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const code = response?.data?.code;
      if (code === 'individual_removal_undo_done' || code === 'individual_placement_undo_done' || code === 'crop_layout_undo_done') {
        reverted.current.add(batchId);
        setSteps(current => current.filter(id => id !== batchId));
        return 'alreadyUndone';
      }
      if (response?.status === 409 || response?.status === 422) {
        // A later edit blocks it; undoing older steps past it would be out of order.
        setSteps([]);
        return 'conflict';
      }
      return 'failed';
    } finally {
      pending.current = false;
    }
  };

  const undoLast = () => (steps.length ? revert(steps[steps.length - 1]) : null);

  return { canUndo: enabled && steps.length > 0, record, revert, undoLast, reset: () => setSteps([]) };
}
