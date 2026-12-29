import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, FormControlLabel, Link, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import axios from 'axios';
import { Link as RouterLink } from 'react-router';
import { listenForAreaRemovalChanges } from '../../../api/areaRemovalChanges';
import { growingAreaRemovalAPI } from '../../../api/api';
import { explainGraphicSaveError } from '../../../api/errors';
import type {
  AreaRemovalConfirmation, AreaRemovalDependencyPage, AreaRemovalGraphicLayout, AreaRemovalPreview, AreaRemovalReceipt, AreaRemovalTarget,
  GeometryFinding, SuggestedSeason,
} from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { formatCalendarDate } from '../../../utils/dateFormat';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../../utils/numberLocalization';
import { ConfirmationDialog } from '../../feedback/ConfirmationDialog';
import { taskDependencyPath } from '../../tasks/taskDependencyRoutes';
import { taskDisplayTitle } from '../../tasks/taskTitles';
import { AffectedPlanList } from './AffectedPlanList';
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';
import type { AreaRemovalRequest } from './geometryChangeBridge';

const LISTED_TARGETS = 8;
const DEPENDENCY_PAGE_SIZE = 20;
const LATER_SEASON_CONFLICTS = new Set([
  'geometry_retirement_plans', 'geometry_retirement_pending_tasks',
  'geometry_retirement_uncertain_use', 'geometry_retirement_recorded_use',
]);

/** A check and the Graphic layout it covered, which the confirmation sends again (#2128). */
type CheckedRemoval = AreaRemovalPreview & { graphicLayout?: AreaRemovalGraphicLayout };

type RemovalProblem = {
  code?: string;
  message?: string;
  retryable: boolean;
};

function errorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const code: unknown = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

export const MAX_AREA_REMOVAL_TARGETS = 50;

/**
 * Removes one or several areas of one kind in one checked step (#1637): the
 * server decides per area whether it is deleted (unused) or retired from the
 * season (used), and the whole set is confirmed or refused together.
 */
export function AreaRemovalDialog({ request, onDone, onChecked, groupNames, container, canUndoRemoval = false }: {
  request: AreaRemovalRequest;
  onDone: (receipt: AreaRemovalReceipt | null) => void;
  onChecked?: (confirmation: AreaRemovalConfirmation, season: number | null) => Promise<void>;
  groupNames?: string;
  container?: () => HTMLElement;
  canUndoRemoval?: boolean;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common', 'dashboard', 'fields']);
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [resolution, setResolution] = useState<'keep' | 'delete'>('keep');
  const selectedResolution = useRef(resolution);
  const [preview, setPreview] = useState<CheckedRemoval | null>(null);
  const [problem, setProblem] = useState<RemovalProblem | null>(null);
  const [rechecked, setRechecked] = useState(false);
  const [busy, setBusy] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(!canUndoRemoval);
  const [seasonId, setSeasonId] = useState(request.season);
  const [dependencyPage, setDependencyPage] = useState<AreaRemovalDependencyPage>();
  const checking = useRef<AbortController | null>(null);
  const confirming = useRef(false);
  const decisionRequired = useRef(!canUndoRemoval);
  const openedDependency = useRef(false);
  const mounted = useRef(true);
  const finish = useEventCallback(onDone);
  /**
   * Refreshes the caller's data and resolves once it is shown. Graphic's next check reads the
   * shown layout, so a check started earlier would be stale again (#2128).
   */
  const reconcile = useEventCallback(async (): Promise<void> => {
    try {
      await request.onReconcile?.();
    } catch {
      // The next check reports what is still wrong.
    }
  });
  const followDependency = () => { openedDependency.current = true; };
  const number = useCallback((value: number) => formatLocalizedNumber(value, locale), [locale]);
  const date = useCallback(
    (value: string) => formatCalendarDate(value, { language: i18n.resolvedLanguage }), [i18n.resolvedLanguage],
  );
  const describeProblem = useCallback((error: unknown, fallbackKey: 'commitFailed' | 'checkFailed'): RemovalProblem => {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    const code = errorCode(error);
    const hasMappedKey = code !== null && (
      i18n.exists(`hierarchy:removal.errors.${code}`)
      || i18n.exists(`hierarchy:geometryChange.errors.${code}`)
    );
    if (hasMappedKey && (status === 400 || status === 409 || code === 'not_found')) {
      return {
        code,
        retryable: code !== 'area_removal_limit' && code !== 'not_found' && code !== 'geometry_area_retired',
      };
    }
    const explained = explainGraphicSaveError(error, t, {
      fallback: t(`removal.errors.${fallbackKey}`),
      unconfirmedFallback: fallbackKey === 'commitFailed'
        ? t('fields:graphical.removal.unconfirmed')
        : t('removal.errors.checkFailed'),
      operation: 'area_save',
    });
    return { message: explained.message, retryable: explained.retryable };
  }, [i18n, t]);
  const save = useCallback(async (
    token: string, season: number | null, graphicLayout?: AreaRemovalGraphicLayout,
  ): Promise<RemovalProblem | null> => {
    confirming.current = true;
    let receipt: AreaRemovalReceipt;
    try {
      const confirmation = { token, request_id: crypto.randomUUID(), graphic_layout: graphicLayout,
        graphic_history: request.graphicHistory };
      if (onChecked) {
        await onChecked(confirmation, season);
        return null;
      }
      const { data } = await growingAreaRemovalAPI.confirm(confirmation);
      receipt = data;
    } catch (error) {
      await reconcile();
      return describeProblem(error, 'commitFailed');
    } finally {
      confirming.current = false;
    }
    finish(receipt);
    return null;
  }, [describeProblem, finish, onChecked, reconcile, request.graphicHistory]);
  const load = useCallback(async (
    season?: number | null, updateNotice = false, page?: AreaRemovalDependencyPage, automatic = false,
  ) => {
    if (confirming.current) return;
    if (request.targets.length > MAX_AREA_REMOVAL_TARGETS) {
      setPreview(null);
      setProblem({ code: 'area_removal_limit', retryable: false });
      setBusy(false);
      decisionRequired.current = true;
      setDialogOpen(true);
      return;
    }
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    setSeasonId(season);
    setDependencyPage(page);
    setProblem(null);
    setRechecked(updateNotice);
    setBusy(true);
    const fetchPreview = async (targetSeason?: number | null): Promise<CheckedRemoval> => {
      // Read for each check, so a recheck after a Graphic refresh sends the current positions.
      const graphicLayout = await request.graphicLayout?.(controller.signal);
      controller.signal.throwIfAborted();
      const { data } = await growingAreaRemovalAPI.preview({
        kind: request.kind, ids: request.targets.map(target => target.id),
        ...(targetSeason !== undefined && { season: targetSeason }),
        resolution: selectedResolution.current,
        ...(page !== undefined && { dependency_page: page }),
        ...(graphicLayout && { graphic_layout: graphicLayout }),
      }, controller.signal);
      return { ...data, graphicLayout };
    };
    try {
      let data = await fetchPreview(season);
      if (controller.signal.aborted) return;
      if (automatic && !decisionRequired.current && data.can_confirm && data.token
        && !data.targets.some(target => target.entries && (target.entries.plan_count || target.entries.task_count))
        && (season === undefined || data.season === season)) {
        const failure = await save(data.token, data.season, data.graphicLayout);
        if (!failure || controller.signal.aborted) return;
        if (failure.code !== 'geometry_preview_stale') {
          setPreview(null);
          setProblem(failure);
          decisionRequired.current = true;
          setDialogOpen(true);
          return;
        }
        data = await fetchPreview(data.season);
        if (controller.signal.aborted) return;
        setRechecked(true);
      }
      if (data.conflicts.some(item => item.code === 'geometry_area_retired')) {
        await reconcile();
        if (controller.signal.aborted || !mounted.current) return;
      }
      setSeasonId(data.season);
      setPreview(data);
      decisionRequired.current = true;
      setDialogOpen(true);
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = errorCode(error);
        // A stale check means Graphic shows an older layout; refresh it before a recheck.
        if (code === 'not_found' || code === 'geometry_preview_stale') {
          await reconcile();
          if (controller.signal.aborted || !mounted.current) return;
        }
        setPreview(null);
        setProblem(describeProblem(error, 'checkFailed'));
        decisionRequired.current = true;
        setDialogOpen(true);
      }
    } finally {
      if (checking.current === controller) {
        checking.current = null;
        setBusy(false);
      }
    }
  }, [describeProblem, request, reconcile, save]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(request.season, false, undefined, canUndoRemoval); });
    return () => {
      active = false;
      checking.current?.abort();
      checking.current = null;
    };
  }, [load, request.season, canUndoRemoval]);

  useEffect(() => {
    const refreshOnReturn = () => {
      if ((!openedDependency.current && !dialogOpen) || document.visibilityState !== 'visible'
        || confirming.current) return;
      openedDependency.current = false;
      void load(seasonId);
    };
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    const stop = listenForAreaRemovalChanges(window.localStorage.getItem('activeProjectId'), refreshOnReturn);
    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
      stop();
    };
  }, [dialogOpen, load, seasonId]);

  // Checks the whole set again from a later season; the page's season stays as it is.
  const chooseSeason = (season: SuggestedSeason) => {
    void load(season.id);
  };

  const finding = (item: GeometryFinding) => {
    const text = t(`removal.findings.${item.code}`, {
        count: Number(item.count ?? 0), formatted: number(Number(item.count ?? 0)),
        date: typeof item.effective_from === 'string' ? date(item.effective_from) : '',
        defaultValue: t(`geometryChange.errors.${item.code}`, { defaultValue: t('geometryChange.findings.fallback') }),
      });
    return request.targets.length > 1 && typeof item.area_name === 'string' ? `${item.area_name} · ${text}` : text;
  };
  const outcome = (target: AreaRemovalTarget) => {
    const inside = (target.descendants.field ?? 0) + (target.descendants.bed ?? 0) + (target.descendants.total ?? 0);
    const values = { count: inside, formatted: number(inside), season: preview?.season_label ?? '' };
    if (target.outcome === 'retire') {
      return target.effective_from ? t(inside ? 'removal.retiredWithInside' : 'removal.retired', values) : '';
    }
    return t(inside ? 'removal.deletedWithInside' : 'removal.deleted', values);
  };

  type DependencyTask = NonNullable<GeometryFinding['tasks']>[number];
  const taskLabel = (task: DependencyTask) => [
    taskDisplayTitle(task, t), task.season?.label, task.due_date && date(task.due_date),
    task.status && t(`dashboard:board.status.${task.status}`),
  ].filter(Boolean).join(' · ');

  const dependencyTasks = [
    ...(preview?.conflicts ?? []).flatMap(conflict => conflict.tasks ?? []),
    ...(preview?.targets ?? []).flatMap(target => target.entries?.tasks ?? []),
  ];
  const taskIdsByLabel = new Map<string, Set<number>>();
  for (const task of dependencyTasks) {
    const label = taskLabel(task);
    const ids = taskIdsByLabel.get(label) ?? new Set<number>();
    ids.add(task.id);
    taskIdsByLabel.set(label, ids);
  }

  const taskLink = (task: DependencyTask) => {
    const title = taskLabel(task);
    const showId = task.show_task_id || (taskIdsByLabel.get(title)?.size ?? 0) > 1;
    const label = showId ? `${title} · #${task.id}` : title;
    return <li key={task.id}>
      {task.linkable !== false && Number.isSafeInteger(task.id) && task.id > 0 ? (
        <Link component={RouterLink} to={taskDependencyPath({ id: task.id, season: task.season?.id ?? null })}
          target="_blank" rel="noopener noreferrer" onClick={followDependency} onAuxClick={followDependency}>{label}</Link>
      ) : label}
    </li>;
  };

  const pageControls = (area: number, kind: AreaRemovalDependencyPage['kind'], count: number, listed: number) => {
    const offset = dependencyPage?.area === area && dependencyPage.kind === kind ? dependencyPage.offset : 0;
    const more = listed > 0 && offset + listed < count;
    if (!offset && !more) return null;
    const jump = (nextOffset: number) => { void load(seasonId, false, { area, kind, offset: nextOffset }); };
    return <Stack direction="row" spacing={1}>
      {offset > 0 && <Button size="small" disabled={busy}
        onClick={() => jump(Math.max(0, offset - DEPENDENCY_PAGE_SIZE))}>{t('removal.previousDependencies')}</Button>}
      {more && <Button size="small" disabled={busy}
        onClick={() => jump(offset + listed)}>{t('removal.moreDependencies')}</Button>}
    </Stack>;
  };

  const planDependencies = (target: AreaRemovalTarget) => {
    const plans = target.affected_plans;
    const entries = target.entries;
    if (!plans?.count && !entries?.task_count) return null;
    return <Box key={target.id}>
      {plans && <AffectedPlanList plans={plans} locale={locale} linked removal deleting={resolution === 'delete'} onFollow={followDependency} />}
      {plans && pageControls(target.id, 'plans', plans.count, plans.results.length)}
      {entries && entries.tasks.length > 0 && <Box component="ul" sx={{ mt: 0, mb: 0, pl: 2.5 }}>
        {entries.tasks.map(taskLink)}
      </Box>}
      {entries && pageControls(target.id, 'tasks', entries.task_count, entries.tasks.length)}
    </Box>;
  };

  const confirm = async () => {
    if (problem || !preview?.can_confirm || !preview.token || confirming.current) return;
    setBusy(true);
    setRechecked(false);
    const failure = await save(preview.token, preview.season, preview.graphicLayout);
    if (!failure || !mounted.current) return;
    if (failure.code === 'geometry_preview_stale') {
      void load(seasonId, true);
      return;
    }
    setPreview(null);
    setProblem(failure);
    setBusy(false);
  };

  if (!dialogOpen) return null;
  const single = request.targets.length === 1;
  const title = single ? t('removal.title', { name: request.targets[0].name })
    : t('removal.titleMany', { count: request.targets.length, formatted: number(request.targets.length) });
  const targets = preview?.targets ?? [];
  const shownTargets = targets.slice(0, LISTED_TARGETS);
  const hidden = targets.length - LISTED_TARGETS;
  const canConfirm = Boolean(preview?.can_confirm && preview.token);
  const showOutcome = canConfirm && !busy && !problem;
  const entries = targets.flatMap(target => target.entries ? [target.entries] : []);
  const hasEntries = entries.some(entry => entry.plan_count || entry.task_count);
  const total = (key: 'plan_count' | 'task_count' | 'actuals' | 'allocations' | 'losses' | 'completed_tasks' | 'attachments') =>
    number(entries.reduce((sum, entry) => sum + entry[key], 0));
  const hasDependencies = preview?.conflicts.some(item => LATER_SEASON_CONFLICTS.has(item.code));
  const needsLaterSeason = !preview?.suggested_season && hasDependencies;
  return (
    <ConfirmationDialog open title={title} container={container} maxWidth="sm" fullWidth disableBackdropClose
      titleSx={{ '@media (max-height: 480px)': { py: 1 } }}
      contentSx={{ '@media (max-height: 480px)': { pb: 1 } }}
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1}>
        {groupNames && <Typography variant="body2">
          {t('fields:graphical.selectionKinds.removeAreasTogether', { names: groupNames })}
        </Typography>}
        {busy && <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={16} />
          <Typography variant="body2">{t('geometryChange.checking')}</Typography>
        </Stack>}
        {preview && !canConfirm && !hasEntries && <Typography variant="body2">
          {t(preview.season === null ? 'removal.blockedUnscoped' : 'removal.blocked')}
        </Typography>}
        {single ? showOutcome && targets[0] && <Typography variant="body2">{outcome(targets[0])}</Typography>
          : targets.length > 0 && <Box component="ul" aria-label={title} sx={{ m: 0, pl: 2.5 }}>
          {shownTargets.map(target => (
            <Typography component="li" variant="body2" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>
              {showOutcome && outcome(target) && <span>{` · ${outcome(target)}`}</span>}
            </Typography>
          ))}
          {hidden > 0 && <Typography component="li" variant="body2">
            <details open={targets.slice(LISTED_TARGETS).some(target => target.id === dependencyPage?.area) || undefined}>
              <summary>{t('removal.more', { count: hidden, formatted: number(hidden) })}</summary>
              <Box component="ul" sx={{ pl: 2.5 }}>
                {targets.slice(LISTED_TARGETS).map(target => (
                  <Box component="li" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
                    <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>
                    {showOutcome && outcome(target) && <span>{` · ${outcome(target)}`}</span>}
                    {planDependencies(target)}
                  </Box>
                ))}
              </Box>
            </details>
          </Typography>}
        </Box>}
        {Boolean(preview?.conflicts.length) && <Alert severity="warning" sx={{ '& .MuiAlert-message': { minWidth: 0 } }}>
          <Stack component="ul" spacing={0.75} sx={{ m: 0, pl: 2, overflowWrap: 'anywhere' }}>
            {preview?.conflicts.map((item, index) => (
              <Box component="li" key={`${item.code}-${String(item.area_id ?? index)}`}>
                {finding(item)}
                {item.tasks && <Box component="ul" sx={{ my: 0.5, pl: 2.5, overflowWrap: 'anywhere' }}>
                  {item.tasks.slice(0, 5).map(taskLink)}
                  {item.tasks.length > 5 && <li><details>
                    <summary>{t('removal.more', {
                      count: item.tasks.length - 5, formatted: number(item.tasks.length - 5),
                    })}</summary>
                    <Box component="ul" sx={{ pl: 2.5 }}>{item.tasks.slice(5).map(taskLink)}</Box>
                  </details></li>}
                </Box>}
                {item.tasks && typeof item.area_id === 'number'
                  && pageControls(item.area_id, 'tasks', item.task_count ?? item.tasks.length, item.tasks.length)}
              </Box>
            ))}
          </Stack>
        </Alert>}
        {hasEntries && <>
          <Typography variant="body2">{t('removal.entryScope', {
            season: preview?.season_label, plans: total('plan_count'), tasks: total('task_count'),
          })}</Typography>
          <RadioGroup aria-label={t('removal.entryChoice')} value={resolution} onChange={(_, value) => {
            const next = value === 'delete' ? 'delete' : 'keep';
            selectedResolution.current = next;
            setResolution(next);
            void load(seasonId);
          }}>
            <FormControlLabel value="keep" control={<Radio />} disabled={busy} label={t('removal.keepEntries')} />
            <FormControlLabel value="delete" control={<Radio />} label={t('removal.deleteEntries')}
              disabled={busy || entries.some(entry => entry.delete_restricted)} />
          </RadioGroup>
          {entries.some(entry => entry.delete_restricted) && <Typography variant="body2">
            {t('removal.findings.area_removal_protected_entries')}
          </Typography>}
          <Typography variant="body2">
            {resolution === 'keep' ? t('removal.keepEffect') : t('removal.deleteEffect', {
              actuals: total('actuals'), harvests: total('allocations'), losses: total('losses'),
              completed: total('completed_tasks'), attachments: total('attachments'),
            })}
          </Typography>
        </>}
        {shownTargets.map(planDependencies)}
        {problem && problem.retryable && <Button size="small" sx={{ alignSelf: 'flex-start' }}
          disabled={busy} onClick={() => { void load(seasonId); }}>{t('removal.recheck')}</Button>}
        {preview?.suggested_season && !canConfirm && <SuggestedSeasonAlert
          season={preview.suggested_season} formatDate={date} disabled={busy} onChoose={chooseSeason} removing />}
        {needsLaterSeason && <Typography variant="body2">{t('removal.noLaterSeason')}</Typography>}
        {rechecked && !busy && !problem && <Alert severity="info">{t('removal.rechecked')}</Alert>}
        {problem && (
          <Alert severity="error" sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
            {problem.message ?? t(`removal.errors.${problem.code}`, {
              max: number(MAX_AREA_REMOVAL_TARGETS),
              defaultValue: t(`geometryChange.errors.${problem.code}`, { defaultValue: t('removal.errors.checkFailed') }),
            })}
          </Alert>
        )}
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t(resolution === 'delete' && hasEntries ? 'removal.confirmDeleteEntries' : 'removal.confirm')}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{ color: 'error', disabled: !showOutcome, sx: { overflowWrap: 'anywhere' } }}
      onCancel={() => { if (!busy || !preview) onDone(null); }}
      onConfirm={() => { void confirm(); }} />
  );
}
