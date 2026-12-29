import type { ReactNode } from 'react';
import { Box, Checkbox, ListItem, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { differenceInCalendarDays, parseISO } from 'date-fns';
import type { Task } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatCalendarDate } from '../../utils/dateFormat';
import { resolveSeasonDateLocale } from '../../seasons/formatSeasonDate';
import { bedTaskDueUrgency, type bedTaskDateBounds } from './bedTaskUrgency';
import { taskDisplayTitle } from './taskTitles';

const dotColors = { overdue: 'error.main', upcoming: 'warning.main', later: 'info.main', undated: 'text.disabled' } as const;

/**
 * One task row in the Graphic selection's checklist (#2124, #2710): the completion checkbox on the
 * left when the user can update status, the title (with its planting when that is ambiguous) in
 * the middle and the due date on the right.
 */
export function CompactBedTaskRow({ task, bounds, saving, updating = false, onToggle, controlRef, context }: {
  task: Task;
  bounds: ReturnType<typeof bedTaskDateBounds>;
  saving: boolean;
  /** This task's status change is being saved. */
  updating?: boolean;
  onToggle?: (id: number, control: HTMLElement) => void;
  controlRef?: (element: HTMLInputElement | null) => void;
  context?: ReactNode;
}) {
  const { t, i18n } = useTranslation(['fields', 'dashboard']);
  const locale = resolveSeasonDateLocale(i18n);
  const title = taskDisplayTitle(task, t);
  const completed = task.status === 'completed';
  const urgency = bedTaskDueUrgency(task.due_date, bounds);
  const dueLabel = () => {
    if (!task.due_date) return t('dashboard:board.noDate');
    if (urgency !== 'upcoming') return formatCalendarDate(task.due_date);
    const days = differenceInCalendarDays(parseISO(task.due_date), parseISO(bounds.today));
    if (days === 0) return t('dashboard:board.metrics.today');
    if (days === 1) return t('graphical.taskLayer.tomorrow');
    return new Intl.RelativeTimeFormat(locale).format(days, 'day');
  };
  const action = t(completed ? 'graphical.taskLayer.reopenNamed' : 'graphical.taskLayer.completeNamed', { title });
  const checked = completed ? !updating : updating;
  return (
    <ListItem disableGutters sx={{ gap: 0.5, py: 0, minHeight: 44, alignItems: 'center' }}>
      {onToggle && (
        <Checkbox checked={checked} disabled={saving} size="small"
          onChange={event => onToggle(task.id, event.currentTarget)}
          slotProps={{ input: { 'aria-label': action, ref: controlRef } }}
          sx={{ width: 44, height: 44, flexShrink: 0, ml: -1.5 }} />
      )}
      <Box sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', py: 0.5 }}>
        <Typography variant="body2" sx={completed ? { textDecoration: 'line-through', color: 'text.secondary' } : undefined}>
          {title}
        </Typography>
        {context}
      </Box>
      <Typography variant="body2" sx={{ flexShrink: 0, maxWidth: '45%', textAlign: 'end', color: 'text.secondary',
        display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 0.75 }}>
        {!completed && (
          <Box component="span" aria-hidden="true"
            sx={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, bgcolor: dotColors[urgency] }} />
        )}
        <span>
          {!completed && urgency === 'overdue' && <>
            <Box component="span" aria-hidden="true" sx={{ fontWeight: 700 }}>! </Box>
            <Box component="span" sx={visuallyHidden}>{t('dashboard:board.metrics.overdue')} </Box>
          </>}
          {task.due_date ? <time dateTime={task.due_date}>{dueLabel()}</time> : dueLabel()}
        </span>
      </Typography>
    </ListItem>
  );
}
