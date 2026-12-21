import { Alert, CircularProgress, Stack, Typography } from '@mui/material';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { useTranslation } from '../i18n';
import type { ImportUndoIssue } from '../api/types';
import { getImportUndoPreviewLines, getImportUndoTextKeys } from '../pages/cropsHistoryUtils';
import { ImportUndoIssueAlerts } from './ImportUndoIssueAlerts';
import type { ProjectHistory } from './useProjectHistory';

export function ImportUndoDialog({ history }: { history: ProjectHistory }) {
  const { t } = useTranslation('crops');
  const preview = history.importUndoPreview;
  const texts = getImportUndoTextKeys(history.pendingImportUndo);
  const previewLines = preview ? getImportUndoPreviewLines(history.pendingImportUndo, preview, t) : [];
  const blocked = Boolean(preview?.conflicts.length);
  const resolveName = (issue: ImportUndoIssue) => history.pendingImportUndo?.children?.find(child =>
    child.object_id === issue.object_id && child.object_type === issue.object_type)?.object_display_name;
  return <ConfirmationDialog
    open={Boolean(history.pendingImportUndo)}
    fullWidth
    title={t(texts.action)}
    titleSx={{ overflowWrap: 'break-word' }}
    messageTypographyProps={{ component: 'div' }}
    message={<Stack spacing={2}>
      <Typography variant="body2">{t(texts.notice)}</Typography>
      {!preview && !history.importUndoError ? <CircularProgress size={24} aria-label={t('history.import.loading')} /> : null}
      {history.importUndoError ? <Alert severity={history.importUndoError === 'already_undone' ? 'info' : 'error'}>
        {t(history.importUndoError === 'already_undone' ? texts.alreadyUndone : 'history.import.previewError')}
      </Alert> : null}
      {preview ? <>
        {/* Conflicts and warnings come first, so a short screen shows them before the confirm button. */}
        {history.importUndoListChanged ? <Alert severity="info">{t('history.import.listChanged')}</Alert> : null}
        <ImportUndoIssueAlerts issues={preview.conflicts} kind="conflict" resolveName={resolveName} />
        <ImportUndoIssueAlerts issues={preview.warnings ?? []} kind="warning" resolveName={resolveName} />
        {previewLines.map((line, index) => (
          <Typography key={index} variant="body2">{line}</Typography>
        ))}
      </> : null}
    </Stack>}
    cancelLabel={t('restoreDialog.cancel')}
    confirmLabel={t(texts.action)}
    onCancel={history.cancelImportUndo}
    onConfirm={() => void history.confirmImportUndo()}
    cancelButtonProps={{ disabled: history.undoBusy }}
    confirmButtonProps={{ disabled: !preview || blocked || history.undoBusy, variant: 'contained' }}
    actionsSx={{ flexWrap: 'wrap', gap: 1, '& > button': { m: 0, maxWidth: '100%', overflowWrap: 'anywhere' } }}
  />;
}
