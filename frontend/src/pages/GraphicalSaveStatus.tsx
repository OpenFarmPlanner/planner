import { Box, CircularProgress, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import CloudDoneOutlinedIcon from '@mui/icons-material/CloudDoneOutlined';
import CloudOffOutlinedIcon from '@mui/icons-material/CloudOffOutlined';
import EditNoteOutlinedIcon from '@mui/icons-material/EditNoteOutlined';
import PendingActionsOutlinedIcon from '@mui/icons-material/PendingActionsOutlined';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import type { GraphicSaveStatus } from './graphicalSaveStatus';

const icons = {
  saved: <CloudDoneOutlinedIcon fontSize="small" />,
  failed: <CloudOffOutlinedIcon fontSize="small" />,
  draft: <EditNoteOutlinedIcon fontSize="small" />,
  confirmation: <PendingActionsOutlinedIcon fontSize="small" />,
} as const;

/**
 * The single save-status indicator of the Graphic workspace toolbar (#1993). It is not an action:
 * a neutral icon names the state in its tooltip and accessible status, and only a failed write uses
 * the error colour. The specific error and its recovery stay where the write failed.
 */
export function GraphicalSaveStatus({ status, labelled = false }: { status: GraphicSaveStatus | null; labelled?: boolean }) {
  const { t } = useTranslation('fields');
  const text = status ? t(`graphical.saveStatus.${status}`) : '';
  if (labelled) {
    // Row and area drawing shows the status beside Done, where it needs no tooltip (#2670).
    return (
      <Box role="status" data-testid="graphical-drawing-status" data-status={status ?? undefined}
        sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minHeight: 44, minWidth: 0,
          color: status === 'failed' ? 'error.main' : 'text.secondary' }}>
        {status && (status === 'saving' ? <CircularProgress size={18} color="inherit" aria-hidden /> : icons[status])}
        <Typography component="span" variant="body2">{text}</Typography>
      </Box>
    );
  }
  return (
    <Box data-testid="graphical-save-status" data-status={status ?? undefined}
      sx={{ display: status ? 'inline-flex' : 'contents', flexShrink: 0 }}>
      <Box role="status" sx={visuallyHidden}>{text}</Box>
      {status && (
        <AppTooltip title={text} describeChild>
          <Box component="span" tabIndex={0} role="img" aria-label={text}
            sx={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: { xs: 32, sm: 40 }, height: 44,
              color: status === 'failed' ? 'error.main' : 'text.secondary', borderRadius: 1,
              '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' } }}>
            {status === 'saving' ? <CircularProgress size={18} color="inherit" aria-hidden /> : icons[status]}
          </Box>
        </AppTooltip>
      )}
    </Box>
  );
}
