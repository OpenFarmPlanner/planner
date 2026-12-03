import { Box, IconButton, ListItem, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import CheckIcon from '@mui/icons-material/Check';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { Task } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../../seasons/formatSeasonDate';
import { AppTooltip } from '../AppTooltip';
import { bedTaskDueUrgency, type bedTaskDateBounds } from './bedTaskUrgency';
import { taskDisplayTitle } from './taskTitles';

const dotColors = { overdue: 'error.main', upcoming: 'warning.main', later: 'info.main', undated: 'text.disabled' } as const;

export function CompactBedTaskRow({ task, bounds, saving, onComplete }: {
  task: Task;
  bounds: ReturnType<typeof bedTaskDateBounds>;
  saving: boolean;
  onComplete?: (id: number, button: HTMLElement) => void;
}) {
  const { t, i18n } = useTranslation(['fields', 'dashboard']);
  const locale = resolveSeasonDateLocale(i18n);
  const title = taskDisplayTitle(task, t);
  const urgency = bedTaskDueUrgency(task.due_date, bounds);
  const dueLabel = () => {
    if (!task.due_date) return t('dashboard:board.noDate');
    if (urgency !== 'upcoming') return formatSeasonDate(task.due_date, locale);
    const days = differenceInCalendarDays(parseISO(task.due_date), parseISO(bounds.today));
    if (days === 0) return t('dashboard:board.metrics.today');
    if (days === 1) return t('graphical.taskLayer.tomorrow');
    return new Intl.RelativeTimeFormat(locale).format(days, 'day');
  };
  const action = t('graphical.taskLayer.completeNamed', { title });
  return (
    <ListItem disableGutters sx={{ gap: 0.75, py: 0.25, minHeight: 28 }}>
      <Box aria-hidden="true" sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, bgcolor: dotColors[urgency] }} />
      <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Typography>
      <Typography variant="caption" sx={{ maxWidth: '42%', textAlign: 'end', overflowWrap: 'anywhere', color: 'text.secondary' }}>
        {urgency === 'overdue' && <>
          <Box component="span" aria-hidden="true" sx={{ fontWeight: 700 }}>! </Box>
          <Box component="span" sx={visuallyHidden}>{t('dashboard:board.metrics.overdue')} </Box>
        </>}
        {task.due_date ? <time dateTime={task.due_date}>{dueLabel()}</time> : dueLabel()}
      </Typography>
      {onComplete && <AppTooltip title={action}>
        <IconButton size="small" aria-label={action} disabled={saving}
          onClick={event => onComplete(task.id, event.currentTarget)} sx={{ width: 44, height: 44, flexShrink: 0 }}>
          <CheckIcon fontSize="small" />
        </IconButton>
      </AppTooltip>}
    </ListItem>
  );
}
