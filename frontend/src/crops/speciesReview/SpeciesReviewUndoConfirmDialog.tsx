import { Stack } from '@mui/material';
import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';
import { ImportUndoIssueAlerts } from '../../navigation/ImportUndoIssueAlerts';
import type { SpeciesReviewUndoConfirmation } from './useSpeciesReviewUndo';

interface Props {
  confirmation: SpeciesReviewUndoConfirmation | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Names the varieties whose inherited values undoing a crop species review changes (#2904). */
export function SpeciesReviewUndoConfirmDialog({ confirmation, busy, onConfirm, onCancel }: Props) {
  const { t } = useTranslation('crops');
  return <ConfirmationDialog
    open={confirmation != null}
    fullWidth
    title={t('speciesReview.undoConfirm')}
    titleSx={{ overflowWrap: 'break-word' }}
    messageTypographyProps={{ component: 'div' }}
    message={<Stack spacing={2}>
      <ImportUndoIssueAlerts issues={confirmation?.warnings ?? []} kind="warning" />
    </Stack>}
    cancelLabel={t('restoreDialog.cancel')}
    confirmLabel={t('speciesReview.undoConfirm')}
    onCancel={onCancel}
    onConfirm={onConfirm}
    cancelButtonProps={{ disabled: busy }}
    confirmButtonProps={{ disabled: busy, variant: 'contained' }}
    disableBackdropClose
  />;
}
