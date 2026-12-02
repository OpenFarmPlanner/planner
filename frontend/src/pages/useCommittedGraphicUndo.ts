import { useCallback, useRef, useState } from 'react';
import axios from 'axios';
import { cropAPI } from '../api/api';

export type CommittedUndoResult = 'undone' | 'redone' | 'alreadyUndone' | 'locked' | 'conflict' | 'failed' | 'busy';

const MAX_STEPS = 20;
const ALREADY_REVERTED = new Set([
  'individual_removal_undo_done', 'individual_placement_undo_done', 'crop_layout_undo_done', 'graphic_area_move_undo_done',
  'geometry_undo_done',
]);

interface CommittedHistory {
  past: number[];
  future: number[];
}

/** Saved moves are redone by reversing the server's checked inverse receipt. */
export function useCommittedGraphicUndo(enabled: boolean) {
  const [history, setHistory] = useState<CommittedHistory>({ past: [], future: [] });
  const reverted = useRef(new Set<number>());
  const pending = useRef(false);
  const scope = useRef(0);

  const record = (batchId: number, canReapply = false) => {
    if ((!enabled && !canReapply) || reverted.current.has(batchId)) return;
    setHistory(current => ({ past: [...current.past.filter(id => id !== batchId), batchId].slice(-MAX_STEPS), future: [] }));
  };

  const step = async (batchId: number, direction: 'undo' | 'redo'): Promise<CommittedUndoResult> => {
    if (reverted.current.has(batchId)) return 'alreadyUndone';
    if (pending.current) return 'busy';
    pending.current = true;
    const revision = scope.current;
    try {
      const { data } = await cropAPI.revertBatch(batchId);
      if (revision !== scope.current) return 'busy';
      reverted.current.add(batchId);
      setHistory(current => {
        if (direction === 'redo') return {
          future: current.future.filter(id => id !== batchId),
          past: data.batch_id === undefined ? current.past : [...current.past, data.batch_id].slice(-MAX_STEPS),
        };
        return {
          past: current.past.filter(id => id !== batchId),
          future: data.batch_id === undefined ? [] : [...current.future, data.batch_id].slice(-MAX_STEPS),
        };
      });
      return direction === 'redo' ? 'redone' : 'undone';
    } catch (error) {
      if (revision !== scope.current) return 'busy';
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const code = response?.data?.code;
      if (ALREADY_REVERTED.has(code)) {
        reverted.current.add(batchId);
        setHistory(current => ({
          past: current.past.filter(id => id !== batchId), future: current.future.filter(id => id !== batchId),
        }));
        return 'alreadyUndone';
      }
      if (code === 'graphic_position_locked' || code === 'graphic_descendant_position_locked') return 'locked';
      if (code === 'graphic_area_move_busy') return 'failed';
      if (response?.status === 409 || response?.status === 422) {
        // A later edit blocks it; stepping past it would be out of order.
        setHistory({ past: [], future: [] });
        return 'conflict';
      }
      return 'failed';
    } finally {
      pending.current = false;
    }
  };

  const last = (direction: 'undo' | 'redo') => {
    const batch = (direction === 'undo' ? history.past : history.future).at(-1);
    return batch === undefined ? null : step(batch, direction);
  };
  const reset = useCallback(() => {
    scope.current += 1;
    reverted.current.clear();
    setHistory({ past: [], future: [] });
  }, []);

  return {
    canUndo: history.past.length > 0, canRedo: history.future.length > 0, record,
    isPending: () => pending.current,
    revert: (batchId: number) => step(batchId, 'undo'), undoLast: () => last('undo'), redoLast: () => last('redo'), reset,
  };
}
