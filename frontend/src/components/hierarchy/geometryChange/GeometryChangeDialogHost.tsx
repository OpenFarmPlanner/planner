import { isAxiosError } from 'axios';
import { useEffect, useRef, useState } from 'react';
import { cropAPI } from '../../../api/api';
import type { AreaRemovalReceipt, GeometryPreviewRequired } from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { showGlobalSnackbar } from '../../../utils/globalSnackbar';
import { GROWING_AREA_UNDONE_EVENT } from '../hooks/useHierarchyData';
import { AreaRemovalDialog } from './AreaRemovalDialog';
import { areaRemovalMessage } from './areaRemovalFeedback';
import { GeometryChangeDialog } from './GeometryChangeDialog';
import {
  registerAreaRemovalHandler, registerBedLengthHandler, registerGeometryChangeHandler, type AreaRemovalRequest, type GeometryChangeResult,
} from './geometryChangeBridge';
import { useBedLengthFeedback } from './useBedLengthFeedback';

type PendingRequest =
  | { type: 'change'; request: GeometryPreviewRequired; resolve: (result: GeometryChangeResult) => void }
  | { type: 'removal'; request: AreaRemovalRequest; resolve: (receipt: AreaRemovalReceipt | null) => void };

/** Mounted once in the app shell so every area save or delete can reach its dialog. */
export function GeometryChangeDialogHost({
  canUndoRemoval = false,
  canCorrectMeasurements = true,
}: {
  canUndoRemoval?: boolean;
  canCorrectMeasurements?: boolean;
}) {
  const { t } = useTranslation(['hierarchy', 'common', 'fields']);
  const [pending, setPending] = useState<PendingRequest | null>(null);
  const pendingRef = useRef<PendingRequest | null>(null);

  const { reportBeds } = useBedLengthFeedback(canUndoRemoval);
  useEffect(() => registerBedLengthHandler(reportBeds), [reportBeds]);

  useEffect(() => {
    // A second request while one is open is declined; the first decision wins.
    const open = (next: PendingRequest): void => {
      if (pendingRef.current) {
        if (next.type === 'change') next.resolve(false);
        else next.resolve(null);
        return;
      }
      pendingRef.current = next;
      setPending(next);
    };
    const unregisterChange = registerGeometryChangeHandler(request => new Promise<GeometryChangeResult>(
      resolve => open({ type: 'change', request, resolve }),
    ));
    const unregisterRemoval = registerAreaRemovalHandler(request => new Promise<AreaRemovalReceipt | null>(
      resolve => open({ type: 'removal', request, resolve }),
    ));
    return () => {
      unregisterChange();
      unregisterRemoval();
    };
  }, []);

  if (!pending) return null;
  const close = (): void => {
    pendingRef.current = null;
    setPending(null);
  };
  if (pending.type === 'change') {
    const key = `change-${pending.request.kind}-${pending.request.id}`;
    return <GeometryChangeDialog key={key} request={pending.request}
      canCorrectMeasurements={canCorrectMeasurements} canUndo={canUndoRemoval} onDone={result => {
        close();
        pending.resolve(result);
      }} />;
  }
  const finishRemoval = (receipt: AreaRemovalReceipt | null) => {
    close();
    pending.resolve(receipt);
    if (!receipt) return;
    showGlobalSnackbar({
      severity: 'success',
      message: areaRemovalMessage(receipt, t),
      ...(canUndoRemoval && {
        actionLabel: t('common:actions.undo'),
        onAction: async () => {
          try {
            await cropAPI.revertBatch(receipt.batch_id);
          } catch (error) {
            const response = isAxiosError(error) ? error.response : undefined;
            if (response?.data?.code === 'geometry_undo_done') {
              window.dispatchEvent(new Event(GROWING_AREA_UNDONE_EVENT));
              showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.committedUndo.alreadyUndone') });
            } else {
              pending.request.onReconcile?.();
              showGlobalSnackbar({
                severity: 'error',
                message: response?.status === 409
                  ? t('removal.undoFailed') : t('fields:graphical.committedUndo.failed'),
              });
            }
            return;
          }
          window.dispatchEvent(new Event(GROWING_AREA_UNDONE_EVENT));
          showGlobalSnackbar({ severity: 'success', message: t('hierarchy:removal.undone') });
          await pending.request.onUndone?.();
        },
      }),
    });
  };
  const key = `remove-${pending.request.kind}-${pending.request.targets.map(target => target.id).join('-')}`;
  return <AreaRemovalDialog key={key} request={pending.request} onDone={finishRemoval} canUndoRemoval={canUndoRemoval} />;
}
