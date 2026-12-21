import { Alert, CircularProgress, Stack, Typography } from '@mui/material';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { useTranslation } from '../i18n';
import type { ImportUndoIssue } from '../api/types';
import { getImportUndoPreviewLines, getImportUndoTextKeys } from '../pages/cropsHistoryUtils';
import type { ProjectHistory } from './useProjectHistory';

const ISSUE_MESSAGE_KEYS: Record<string, string> = {
  later_edit: 'history.import.laterEdit',
  unavailable_state: 'history.import.unavailableState',
  inherited_values: 'history.import.inheritedValues',
};

function ImportUndoIssueAlerts({ issues, history }: { issues: ImportUndoIssue[]; history: ProjectHistory }) {
  const { t } = useTranslation('crops');
  const codes = [...new Set(issues.map(issue => issue.code))];
  return codes.map(code => {
    const names = [...new Set(issues.filter(issue => issue.code === code)
      .map(issue => issue.object_display_name || history.pendingImportUndo?.children?.find(child =>
        child.object_id === issue.object_id && child.object_type === issue.object_type)?.object_display_name)
      .filter((name): name is string => Boolean(name)))];
    return <Alert severity="warning" key={code}>
      <Typography variant="body2">{t(ISSUE_MESSAGE_KEYS[code] ?? 'history.import.dependentData')}</Typography>
      {names.length ? <Stack component="ul" spacing={0.5} sx={{ pl: 2, mb: 0 }}>
        {names.map(name => <Typography component="li" variant="body2" key={name} sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>)}
      </Stack> : null}
    </Alert>;
  });
}

export function ImportUndoDialog({ history }: { history: ProjectHistory }) {
  const { t } = useTranslation('crops');
  const preview = history.importUndoPreview;
  const texts = getImportUndoTextKeys(history.pendingImportUndo);
  const previewLines = preview ? getImportUndoPreviewLines(history.pendingImportUndo, preview, t) : [];
  const blocked = Boolean(preview?.conflicts.length);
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
        {previewLines.map((line, index) => (
          <Typography key={index} variant="body2">{line}</Typography>
        ))}
        <ImportUndoIssueAlerts issues={preview.conflicts} history={history} />
        <ImportUndoIssueAlerts issues={preview.warnings ?? []} history={history} />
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
