import axios from 'axios';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Alert, Box, Button, CircularProgress, List, ListItem, Stack, Typography } from '@mui/material';
import CheckIcon from '@mui/icons-material/Check';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ReplayIcon from '@mui/icons-material/Replay';
import { taskAPI } from '../../api/api';
import { explainGraphicSaveError } from '../../api/errors';
import type { Task, TaskStatus } from '../../api/types';
import { useTranslation } from '../../i18n';
import { formatSeasonDate, resolveSeasonDateLocale } from '../../seasons/formatSeasonDate';
import LoadRetryButton from '../LoadRetryButton';
import { isOpenTask } from './taskBoard';
import { useBedTaskDateBounds } from './useBedTaskDateBounds';
import { bedTaskUrgencyLabel, orderBedTasks, summarizeBedTasks } from './bedTaskUrgency';
import { CompactBedTaskRow } from './CompactBedTaskRow';
import { taskDisplayTitle } from './taskTitles';

const COMPACT_TASKS = 3;
const UNAVAILABLE_TASK_AREA_MESSAGE = 'this growing area is unavailable on the task date.';

type TargetTaskStatus = Extract<TaskStatus, 'pending' | 'in_progress' | 'completed'>;

interface FailedTaskAction {
  id: number;
  targetStatus: TargetTaskStatus;
  message: string;
  retryable: boolean;
}

interface PendingFocus {
  taskId: number;
  expectedOpen: boolean;
  fallbackIds: number[];
}

function isUnavailableTaskAreaError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return false;
  const data: unknown = error.response.data;
  if (!data || typeof data !== 'object') return false;
  const record = data as Record<string, unknown>;
  const fieldErrors = record.field_errors && typeof record.field_errors === 'object'
    ? (record.field_errors as Record<string, unknown>).field
    : undefined;
  const raw = fieldErrors ?? record.field;
  const entries = Array.isArray(raw) ? raw : [raw];
  return entries.some(entry => typeof entry === 'string' && entry.trim().toLowerCase() === UNAVAILABLE_TASK_AREA_MESSAGE);
}

interface BedTaskListProps {
  tasks: readonly Task[];
  loading: boolean;
  failed: boolean;
  refresh: () => void;
  canComplete?: boolean;
  /** The Graphic selection's checklist: three open tasks with in-place expansion and a collapsible completed group (#2124, #2710). */
  compact?: boolean;
  noOpenTasksLabel?: string;
  loadErrorMessage?: string;
  renderContext?: (task: Task) => ReactNode;
}

export function BedTaskList({
  tasks, loading, failed, refresh, canComplete = true, compact = false, noOpenTasksLabel, loadErrorMessage, renderContext,
}: BedTaskListProps) {
  const { t, i18n } = useTranslation(['fields', 'dashboard', 'common']);
  const locale = resolveSeasonDateLocale(i18n);
  const [failedAction, setFailedAction] = useState<FailedTaskAction | null>(null);
  const [savingTask, setSavingTask] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [completedOpen, setCompletedOpen] = useState(false);
  const [recentCompletedIds, setRecentCompletedIds] = useState<number[]>([]);
  const saveLock = useRef(false);
  const priorStatusRef = useRef(new Map<number, TaskStatus>());
  const taskList = useRef<HTMLDivElement>(null);
  const controlRefs = useRef(new Map<number, HTMLElement>());
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const completedToggleRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const listId = useId();
  const completedListId = useId();
  const completedToggleId = useId();
  const saving = savingTask !== null;
  const ordered = orderBedTasks(tasks);
  const open = ordered.filter(isOpenTask);
  const recentOrder = new Map(recentCompletedIds.map((id, index) => [id, index]));
  const completed = ordered.filter(task => task.status === 'completed').sort((a, b) => {
    const aRecent = recentOrder.get(a.id);
    const bRecent = recentOrder.get(b.id);
    if (aRecent !== undefined && bRecent !== undefined) return aRecent - bRecent;
    if (aRecent !== undefined) return -1;
    if (bRecent !== undefined) return 1;
    return 0;
  });
  const history = {
    completed,
    cancelled: ordered.filter(task => task.status === 'cancelled'),
  };
  const bounds = useBedTaskDateBounds();
  const { urgency, outstanding, undated } = summarizeBedTasks(ordered, bounds);
  const visible = compact && !expanded ? open.slice(0, COMPACT_TASKS) : open;
  const more = open.length - COMPACT_TASKS;

  const setControlRef = (id: number, element: HTMLElement | null) => {
    if (element) controlRefs.current.set(id, element);
    else controlRefs.current.delete(id);
  };

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || loading || savingTask !== null) return;
    const targetTask = tasks.find(item => item.id === pending.taskId);
    if (!targetTask) {
      pendingFocusRef.current = null;
      return;
    }
    if (isOpenTask(targetTask) !== pending.expectedOpen) return;
    pendingFocusRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !taskList.current?.contains(active)) return;
    for (const candidateId of pending.fallbackIds) {
      const control = controlRefs.current.get(candidateId);
      if (control && !control.hasAttribute('disabled')) {
        control.focus({ preventScroll: true });
        return;
      }
    }
    if (pending.expectedOpen && compact && moreButtonRef.current) {
      moreButtonRef.current.focus({ preventScroll: true });
      return;
    }
    if (completedToggleRef.current) {
      completedToggleRef.current.focus({ preventScroll: true });
      return;
    }
    taskList.current?.focus({ preventScroll: true });
  }, [loading, savingTask, tasks, compact, completedOpen, expanded]);

  const changeStatus = async (id: number, targetStatus: TargetTaskStatus, trigger?: HTMLElement) => {
    if (!canComplete || saveLock.current) return;
    const current = tasks.find(task => task.id === id);
    if (!current) return;
    const completing = targetStatus === 'completed';
    if (completing ? !isOpenTask(current) : current.status !== 'completed') return;

    const triggerNode = trigger ?? (document.activeElement instanceof HTMLElement
      && taskList.current?.contains(document.activeElement) ? document.activeElement : undefined);
    const restoreFocus = Boolean(triggerNode && (document.activeElement === triggerNode || triggerNode.contains(document.activeElement)));
    const fallbackIds: number[] = [];
    if (completing) {
      const openIndex = open.findIndex(item => item.id === id);
      if (open.length > 1 && openIndex !== -1) {
        const next = open[openIndex + 1] ?? open[openIndex - 1];
        if (next) fallbackIds.push(next.id);
      } else if (compact) {
        fallbackIds.push(id);
      }
    } else {
      fallbackIds.push(id);
    }

    saveLock.current = true;
    setSavingTask(id);
    setFailedAction(null);
    try {
      await taskAPI.updateStatus(id, targetStatus);
      if (completing) {
        priorStatusRef.current.set(id, current.status);
        setRecentCompletedIds(prev => [id, ...prev.filter(item => item !== id)]);
        if (compact) setCompletedOpen(true);
      } else {
        priorStatusRef.current.delete(id);
        setRecentCompletedIds(prev => prev.filter(item => item !== id));
        if (compact && completed.length <= 1) setCompletedOpen(false);
      }
      if (restoreFocus) {
        pendingFocusRef.current = { taskId: id, expectedOpen: !completing, fallbackIds };
        if (document.activeElement === triggerNode || document.activeElement === document.body) {
          taskList.current?.focus({ preventScroll: true });
        }
      }
      refresh();
    } catch (failure) {
      const areaUnavailable = !completing && isUnavailableTaskAreaError(failure);
      if (areaUnavailable) {
        setFailedAction({
          id,
          targetStatus,
          message: t('fields:graphical.taskLayer.reopenAreaUnavailable'),
          retryable: false,
        });
      } else {
        const explained = explainGraphicSaveError(failure, t, {
          fallback: t('fields:graphical.taskLayer.saveError'),
          unconfirmedFallback: t('fields:graphical.taskLayer.saveUnconfirmed'),
        });
        setFailedAction({
          id,
          targetStatus,
          message: explained.message,
          retryable: explained.retryable,
        });
      }
      if (restoreFocus) {
        pendingFocusRef.current = { taskId: id, expectedOpen: isOpenTask(current), fallbackIds: [id] };
      }
    } finally {
      saveLock.current = false;
      setSavingTask(null);
    }
  };

  const toggleCompactTask = (id: number, control: HTMLElement) => {
    const current = tasks.find(task => task.id === id);
    if (!current) return;
    if (isOpenTask(current)) {
      void changeStatus(id, 'completed', control);
    } else if (current.status === 'completed') {
      const restoredStatus: TargetTaskStatus = priorStatusRef.current.get(id) === 'in_progress' ? 'in_progress' : 'pending';
      void changeStatus(id, restoredStatus, control);
    }
  };

  const reopenTask = (id: number, control: HTMLElement) => {
    const restoredStatus: TargetTaskStatus = priorStatusRef.current.get(id) === 'in_progress' ? 'in_progress' : 'pending';
    void changeStatus(id, restoredStatus, control);
  };

  const renderTask = (task: Task) => {
    if (compact) return <CompactBedTaskRow key={task.id} task={task} bounds={bounds} saving={saving}
      updating={savingTask === task.id} onToggle={canComplete ? toggleCompactTask : undefined}
      controlRef={node => setControlRef(task.id, node)} context={renderContext?.(task)} />;
    const title = taskDisplayTitle(task, t);
    const isCompleted = task.status === 'completed';
    return (
      <ListItem key={task.id} disableGutters sx={{ py: 0.5, gap: 1, alignItems: 'center' }}>
        <Stack spacing={0.25} sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          <Typography variant="body1" sx={isCompleted ? { textDecoration: 'line-through', color: 'text.secondary' } : undefined}>
            {title}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {task.due_date ? formatSeasonDate(task.due_date, locale) : t('dashboard:board.noDate')}
            {' · '}{t(task.status === 'cancelled' ? 'graphical.display.cancelledStatus' : `dashboard:board.status.${task.status}`)}
          </Typography>
          {renderContext?.(task)}
        </Stack>
        {canComplete && isOpenTask(task) && <Button size="small" startIcon={<CheckIcon fontSize="small" />}
          ref={node => setControlRef(task.id, node)}
          aria-label={t('fields:graphical.taskLayer.completeNamed', { title })}
          onClick={event => void changeStatus(task.id, 'completed', event.currentTarget)} disabled={saving}
          sx={{ minHeight: 44, flexShrink: 0 }}>
          {t('fields:graphical.taskLayer.complete')}
        </Button>}
        {canComplete && isCompleted && <Button size="small" startIcon={<ReplayIcon fontSize="small" />}
          ref={node => setControlRef(task.id, node)}
          aria-label={t('fields:graphical.taskLayer.reopenNamed', { title })}
          onClick={event => reopenTask(task.id, event.currentTarget)} disabled={saving}
          sx={{ minHeight: 44, flexShrink: 0 }}>
          {t('fields:graphical.taskLayer.reopen')}
        </Button>}
      </ListItem>
    );
  };

  const showFailedAlert = failedAction !== null && !loading && tasks.some(task => (
    task.id === failedAction.id
    && (failedAction.targetStatus === 'completed' ? isOpenTask(task) : task.status === 'completed')
  ));
  const completedLabel = t('graphical.display.completedTasks', { count: history.completed.length });

  return (
    <Box ref={taskList} tabIndex={-1} aria-label={t('dashboard:board.title')}
      sx={compact ? { borderTop: 1, borderColor: 'divider', pt: 1 } : undefined}>
      {loading ? <CircularProgress size={20} aria-label={t('common:messages.loading')} /> : null}
      {failed ? <Alert severity="error" action={<LoadRetryButton onClick={refresh} />}>
        {loadErrorMessage ?? t('fields:graphical.taskLayer.loadError')}
      </Alert> : null}
      {showFailedAlert ? (
        <Alert severity="error" sx={compact ? {
          display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)',
          '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
          '& .MuiAlert-action': {
            gridColumn: 2, justifySelf: 'start', paddingTop: 0, ml: -1, pl: 0, mr: 0,
            '& .MuiButton-root': { px: 1, py: 0.5, minWidth: 0 },
          },
        } : {
          '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
        }} action={failedAction.retryable
          ? <LoadRetryButton onClick={() => void changeStatus(failedAction.id, failedAction.targetStatus)} />
          : undefined}>
          {failedAction.message}
        </Alert>
      ) : null}
      {!loading && !failed && (
        <Typography role={compact || renderContext ? 'status' : undefined}
          variant={compact && open.length > 0 ? 'subtitle2' : 'body2'}
          color={compact && open.length > 0 ? 'text.primary' : 'text.secondary'}>
          {(compact ? open.length : ordered.length) === 0
            ? noOpenTasksLabel ?? t(compact ? 'graphical.objects.noOpenTasks' : 'graphical.taskLayer.none') : (
            <>
              {!compact && urgency ? `${bedTaskUrgencyLabel(urgency, t)} · ` : ''}
              {t('graphical.taskLayer.outstanding', { count: outstanding })}
              {!compact && undated > 0 ? ` · ${t('graphical.taskLayer.undatedCount', { count: undated })}` : ''}
            </>
          )}
        </Typography>
      )}
      {visible.length > 0 && <List id={listId} dense disablePadding>{visible.map(renderTask)}</List>}
      {compact && more > 0 && <Button ref={moreButtonRef} size="small" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(current => !current)} sx={{ minHeight: 44 }}>
        {expanded ? t('graphical.objects.fewerTasks') : t('graphical.objects.moreTasks', { count: more })}
      </Button>}
      {compact && !loading && !failed && history.completed.length > 0 && (
        <Box sx={{ mt: 0.5 }}>
          <Button type="button" variant="text" size="small"
            ref={node => { completedToggleRef.current = node; }}
            id={completedToggleId} aria-expanded={completedOpen} aria-controls={completedListId}
            endIcon={completedOpen ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
            onClick={() => setCompletedOpen(current => !current)}
            sx={{ minHeight: 44, px: 0.5, ml: -0.5, color: 'text.secondary', justifyContent: 'flex-start', textAlign: 'start' }}>
            {completedLabel}
          </Button>
          {completedOpen && (
            <List id={completedListId} aria-labelledby={completedToggleId} dense disablePadding>
              {history.completed.map(renderTask)}
            </List>
          )}
        </Box>
      )}
      {!compact && (['completed', 'cancelled'] as const).map(status => history[status].length > 0 && (
        <Box component="details" key={status}>
          <Box component="summary"
            ref={status === 'completed' ? (node: HTMLElement | null) => { completedToggleRef.current = node; } : undefined}
            sx={{ cursor: 'pointer', typography: 'body2', py: 1.25, minHeight: 44 }}>
            {t(`graphical.display.${status}Tasks`, { count: history[status].length })}
          </Box>
          <List dense disablePadding>{history[status].map(renderTask)}</List>
        </Box>
      ))}
    </Box>
  );
}
