import { ConfirmationDialog } from '../../components/feedback/ConfirmationDialog';
import { useTranslation } from '../../i18n';

interface DiscardChangesConfirmationProps {
  open: boolean;
  onKeep: () => void;
  onDiscard: () => void;
}

/** "Discard changes?" of the contribution dialogs and their text fields. */
export default function DiscardChangesConfirmation({ open, onKeep, onDiscard }: DiscardChangesConfirmationProps) {
  const { t } = useTranslation('crops');
  return (
    <ConfirmationDialog
      open={open}
      title={t('form.discardChangesTitle')}
      message={t('form.discardChangesMessage')}
      cancelLabel={t('form.discardCancel')}
      confirmLabel={t('form.discardConfirm')}
      fullWidth
      actionsSx={{ flexWrap: 'wrap', gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}
      confirmButtonProps={{ color: 'error', variant: 'contained' }}
      onCancel={onKeep}
      onConfirm={onDiscard}
    />
  );
}
