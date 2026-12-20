import { useCallback, useRef, useState } from 'react';
import axios from 'axios';
import { cropAPI } from '../api/api';

export type CommittedUndoResult = 'undone' | 'redone' | 'alreadyUndone' | 'conflict' | 'failed' | 'recordsChanged' | 'busy';

const MAX_STEPS = 20;
const ALREADY_REVERTED = new Set([
  'individual_removal_undo_done', 'individual_placement_undo_done', 'crop_layout_undo_done', 'graphic_area_move_undo_done',
  'geometry_undo_done',
]);

interface CommittedHistory {
  past: CommittedStep[];
  future: CommittedStep[];
}

interface CommittedStep {
  id: number;
  physicalArea: boolean;
  afterUndo?: () => void;
}

/** Saved moves are redone by reversing the server's checked inverse receipt. */
export function useCommittedGraphicUndo(enabled: boolean, allowPhysicalAreas = true) {
  const [history, setHistory] = useState<CommittedHistory>({ past: [], future: [] });
  const reverted = useRef(new Set<number>());
  const pending = useRef(false);
  const scope = useRef(0);
  const lastFailure = useRef<unknown>(undefined);

  const record = (batchId: number, canReapply = false, physicalArea = false, afterUndo?: () => void) => {
    if ((!enabled && !canReapply) || reverted.current.has(batchId)) return;
    setHistory(current => ({
      past: [...current.past.filter(item => item.id !== batchId), { id: batchId, physicalArea, afterUndo }].slice(-MAX_STEPS),
      future: [],
    }));
  };

  const step = async ({ id: batchId, physicalArea, afterUndo }: CommittedStep, direction: 'undo' | 'redo'): Promise<CommittedUndoResult> => {
    if (physicalArea && !allowPhysicalAreas) return 'busy';
    if (reverted.current.has(batchId)) return 'alreadyUndone';
    if (pending.current) return 'busy';
    pending.current = true;
    lastFailure.current = undefined;
    const revision = scope.current;
    try {
      const { data } = await cropAPI.revertBatch(batchId);
      if (revision !== scope.current) return 'busy';
      reverted.current.add(batchId);
      const inverse = data.batch_id === undefined ? null : { id: data.batch_id, physicalArea };
      setHistory(current => {
        if (direction === 'redo') return {
          future: current.future.filter(item => item.id !== batchId),
          past: inverse ? [...current.past, inverse].slice(-MAX_STEPS) : current.past,
        };
        return {
          past: current.past.filter(item => item.id !== batchId),
          future: inverse ? [...current.future, inverse].slice(-MAX_STEPS) : [],
        };
      });
      if (direction === 'undo') afterUndo?.();
      return direction === 'redo' ? 'redone' : 'undone';
    } catch (error) {
      if (revision !== scope.current) return 'busy';
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const code = response?.data?.code;
      if (ALREADY_REVERTED.has(code)) {
        reverted.current.add(batchId);
        setHistory(current => ({
          past: current.past.filter(item => item.id !== batchId), future: current.future.filter(item => item.id !== batchId),
        }));
        return 'alreadyUndone';
      }
      if (code === 'graphic_area_move_busy' || code === 'geometry_undo_busy') {
        lastFailure.current = error;
        return 'failed';
      }
      if (response?.status === 409 || response?.status === 422) {
        // A later edit blocks it; stepping past it would be out of order.
        setHistory({ past: [], future: [] });
        return code === 'individual_move_records_changed' ? 'recordsChanged' : 'conflict';
      }
      lastFailure.current = error;
      return 'failed';
    } finally {
      pending.current = false;
    }
  };

  const canStep = ({ physicalArea }: CommittedStep) => allowPhysicalAreas || !physicalArea;
  const undoCandidate = history.past.filter(canStep).at(-1);
  const redoCandidate = history.future.filter(canStep).at(-1);
  const reset = useCallback(() => {
    scope.current += 1;
    reverted.current.clear();
    setHistory({ past: [], future: [] });
  }, []);

  return {
    canUndo: Boolean(undoCandidate), canRedo: Boolean(redoCandidate), record,
    isPending: () => pending.current,
    getLastFailure: () => lastFailure.current,
    revert: (id: number, physicalArea = false) => step(history.past.find(item => item.id === id) ?? { id, physicalArea }, 'undo'),
    undoLast: () => undoCandidate ? step(undoCandidate, 'undo') : null,
    redoLast: () => redoCandidate ? step(redoCandidate, 'redo') : null, reset,
  };
}
