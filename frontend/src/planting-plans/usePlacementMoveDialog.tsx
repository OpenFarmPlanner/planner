import { useCallback, useRef, useState, type ReactNode } from 'react';
import type { PlacementMoveRefusal } from '../api/types';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { useTranslation } from '../i18n';

const REASON_KEYS: Record<PlacementMoveRefusal, string> = {
  layout_move_bed_too_small: 'fields:graphical.cropLayout.moveBedTooSmall',
  layout_move_bed_unmeasured: 'fields:graphical.cropLayout.moveBedUnmeasured',
  layout_move_position_occupied: 'fields:graphical.cropLayout.movePositionOccupied',
};

export interface PlacementMoveQuestion {
  code: PlacementMoveRefusal;
  fromBed: string;
  toBed: string;
}

/** Asks whether a plan moves to another bed without the placement that cannot come along (#3505). */
export function usePlacementMoveDialog(): {
  confirmRemoval: (question: PlacementMoveQuestion) => Promise<boolean>;
  dialog: ReactNode;
} {
  const { t } = useTranslation(['plantingPlans', 'fields', 'common']);
  const [question, setQuestion] = useState<PlacementMoveQuestion | null>(null);
  const resolveRef = useRef<((confirmed: boolean) => void) | null>(null);
  const confirmRemoval = useCallback((asked: PlacementMoveQuestion) => new Promise<boolean>((resolve) => {
    resolveRef.current?.(false);
    resolveRef.current = resolve;
    setQuestion(asked);
  }), []);
  const finish = (confirmed: boolean): void => {
    resolveRef.current?.(confirmed);
    resolveRef.current = null;
    setQuestion(null);
  };
  const dialog = (
    <ConfirmationDialog
      open={question !== null}
      title={t('plantingPlans:placementMove.title')}
      message={question && t('plantingPlans:placementMove.message', {
        from: question.fromBed, to: question.toBed, reason: t(REASON_KEYS[question.code]),
      })}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('plantingPlans:placementMove.confirm')}
      onCancel={() => finish(false)}
      onConfirm={() => finish(true)}
      actionsSx={{ flexWrap: 'wrap' }}
      cancelButtonProps={{ sx: { minHeight: 44 } }}
      confirmButtonProps={{ color: 'error', sx: { minHeight: 44 } }}
      disableBackdropClose
    />
  );
  return { confirmRemoval, dialog };
}
