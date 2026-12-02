import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Link, Stack, Typography } from '@mui/material';
import axios from 'axios';
import { Link as RouterLink } from 'react-router';
import { growingAreaRemovalAPI } from '../../../api/api';
import type {
  AreaRemovalDependencyPage, AreaRemovalPreview, AreaRemovalReceipt, AreaRemovalTarget, GeometryFinding,
  SuggestedSeason,
} from '../../../api/types';
import { useTranslation } from '../../../i18n';
import { formatSeasonDate } from '../../../seasons/formatSeasonDate';
import { formatLocalizedNumber, resolveLocaleFromLanguage } from '../../../utils/numberLocalization';
import { ConfirmationDialog } from '../../feedback/ConfirmationDialog';
import { taskDependencyPath } from '../../tasks/taskDependencyRoutes';
import { AffectedPlanList } from './AffectedPlanList';
import { SuggestedSeasonAlert } from './SuggestedSeasonAlert';
import type { AreaRemovalRequest } from './geometryChangeBridge';

const LISTED_TARGETS = 8;
const DEPENDENCY_PAGE_SIZE = 20;
const LATER_SEASON_CONFLICTS = new Set([
  'geometry_retirement_plans', 'geometry_retirement_pending_tasks',
  'geometry_retirement_uncertain_use', 'geometry_retirement_recorded_use',
]);

function errorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const code: unknown = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

/**
 * Removes one or several areas of one kind in one checked step (#1637): the
 * server decides per area whether it is deleted (unused) or retired from the
 * season (used), and the whole set is confirmed or refused together.
 */
export function AreaRemovalDialog({ request, onDone, container }: {
  request: AreaRemovalRequest;
  onDone: (receipt: AreaRemovalReceipt | null) => void;
  container?: () => HTMLElement;
}) {
  const { t, i18n } = useTranslation(['hierarchy', 'common']);
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [preview, setPreview] = useState<AreaRemovalPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [seasonId, setSeasonId] = useState(request.season);
  const [dependencyPage, setDependencyPage] = useState<AreaRemovalDependencyPage>();
  const checking = useRef<AbortController | null>(null);
  const confirming = useRef(false);
  const openedDependency = useRef(false);
  const followDependency = () => { openedDependency.current = true; };
  const number = useCallback((value: number) => formatLocalizedNumber(value, locale), [locale]);
  const date = useCallback((value: string) => formatSeasonDate(value, locale), [locale]);
  const load = useCallback(async (
    season?: number | null, updateNotice: string | null = null, page?: AreaRemovalDependencyPage,
  ) => {
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    setSeasonId(season);
    setDependencyPage(page);
    setPreview(null);
    setProblem(null);
    setNotice(updateNotice);
    setBusy(true);
    try {
      const { data } = await growingAreaRemovalAPI.preview({
        kind: request.kind, ids: request.targets.map(target => target.id),
        ...(season !== undefined && { season }),
        ...(page !== undefined && { dependency_page: page }),
      }, controller.signal);
      if (controller.signal.aborted) return;
      setSeasonId(data.season);
      setPreview(data);
    } catch (error) {
      if (!controller.signal.aborted) setProblem(errorCode(error) ?? 'generic');
    } finally {
      if (checking.current === controller) {
        checking.current = null;
        setBusy(false);
      }
    }
  }, [request]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void load(request.season); });
    return () => {
      active = false;
      checking.current?.abort();
      checking.current = null;
    };
  }, [load, request.season]);

  useEffect(() => {
    const refreshOnReturn = () => {
      if (!openedDependency.current || document.visibilityState !== 'visible'
        || checking.current || confirming.current) return;
      openedDependency.current = false;
      void load(seasonId);
    };
    window.addEventListener('focus', refreshOnReturn);
    document.addEventListener('visibilitychange', refreshOnReturn);
    return () => {
      window.removeEventListener('focus', refreshOnReturn);
      document.removeEventListener('visibilitychange', refreshOnReturn);
    };
  }, [load, seasonId]);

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

  const taskLink = (task: NonNullable<GeometryFinding['tasks']>[number]) => {
    const label = [task.title, task.season?.label, task.due_date && date(task.due_date),
      task.show_task_id ? `#${task.id}` : null].filter(Boolean).join(' · ');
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
    const jump = (nextOffset: number) => { void load(seasonId, null, { area, kind, offset: nextOffset }); };
    return <Stack direction="row" spacing={1}>
      {offset > 0 && <Button size="small" disabled={busy}
        onClick={() => jump(Math.max(0, offset - DEPENDENCY_PAGE_SIZE))}>{t('removal.previousDependencies')}</Button>}
      {more && <Button size="small" disabled={busy}
        onClick={() => jump(offset + listed)}>{t('removal.moreDependencies')}</Button>}
    </Stack>;
  };

  const planDependencies = (target: AreaRemovalTarget) => {
    const plans = target.affected_plans;
    if (!plans?.count) return null;
    return <Box key={target.id}>
      <AffectedPlanList plans={plans} locale={locale} linked removal onFollow={followDependency} />
      {pageControls(target.id, 'plans', plans.count, plans.results.length)}
    </Box>;
  };

  const confirm = async () => {
    if (!preview?.can_confirm || !preview.token || checking.current || confirming.current) return;
    confirming.current = true;
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const { data } = await growingAreaRemovalAPI.confirm(preview.token, crypto.randomUUID());
      onDone(data);
    } catch (error) {
      if (errorCode(error) === 'geometry_preview_stale') {
        void load(seasonId, t('removal.rechecked'));
        return;
      }
      setBusy(false);
      setProblem(errorCode(error) ?? 'generic');
    } finally {
      confirming.current = false;
    }
  };

  const single = request.targets.length === 1;
  const title = single ? t('removal.title', { name: request.targets[0].name })
    : t('removal.titleMany', { count: request.targets.length, formatted: number(request.targets.length) });
  const targets = preview?.targets ?? [];
  const shownTargets = targets.slice(0, LISTED_TARGETS);
  const hidden = targets.length - LISTED_TARGETS;
  const hasSeasonalRemoval = targets.some(target => target.outcome === 'retire' && target.effective_from);
  const hasDependencies = preview?.conflicts.some(item => LATER_SEASON_CONFLICTS.has(item.code));
  const needsLaterSeason = !preview?.suggested_season && hasDependencies;
  return (
    <ConfirmationDialog open title={title} container={container} maxWidth="sm" fullWidth disableBackdropClose
      messageTypographyProps={{ component: 'div' }}
      message={<Stack spacing={1.5}>
        {busy && !preview && <Stack role="status" direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <CircularProgress size={16} />
          <Typography variant="body2">{t('geometryChange.checking')}</Typography>
        </Stack>}
        {single ? targets[0] && <Typography variant="body2">{outcome(targets[0])}</Typography>
          : targets.length > 0 && <Box component="ul" aria-label={title} sx={{ m: 0, pl: 2.5 }}>
          {shownTargets.map(target => (
            <Typography component="li" variant="body2" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>
              {outcome(target) && ` · ${outcome(target)}`}
            </Typography>
          ))}
          {hidden > 0 && <Typography component="li" variant="body2">
            <details open={targets.slice(LISTED_TARGETS).some(target => target.id === dependencyPage?.area) || undefined}>
              <summary>{t('removal.more', { count: hidden, formatted: number(hidden) })}</summary>
              <Box component="ul" sx={{ pl: 2.5 }}>
                {targets.slice(LISTED_TARGETS).map(target => (
                  <Box component="li" key={target.id} sx={{ overflowWrap: 'anywhere' }}>
                    <Box component="span" sx={{ fontWeight: 600 }}>{target.name}</Box>
                    {outcome(target) && ` · ${outcome(target)}`}
                    {planDependencies(target)}
                  </Box>
                ))}
              </Box>
            </details>
          </Typography>}
        </Box>}
        {hasSeasonalRemoval && <Typography variant="body2">{t('removal.explanation')}</Typography>}
        {preview?.conflicts.map((item, index) => (
          <Alert severity="error" key={`${item.code}-${String(item.area_id ?? index)}`}>
            {finding(item)}
            {item.tasks && <Box component="ul" sx={{ my: 0.5, pl: 2.5, overflowWrap: 'anywhere' }}>
              {item.tasks.slice(0, 5).map(taskLink)}
              {item.tasks.length > 5 && <li><details>
                <summary>{t('removal.more', { count: item.tasks.length - 5, formatted: number(item.tasks.length - 5) })}</summary>
                <Box component="ul" sx={{ pl: 2.5 }}>{item.tasks.slice(5).map(taskLink)}</Box>
              </details></li>}
            </Box>}
            {item.tasks && typeof item.area_id === 'number'
              && pageControls(item.area_id, 'tasks', item.task_count ?? item.tasks.length, item.tasks.length)}
          </Alert>
        ))}
        {shownTargets.map(planDependencies)}
        {(hasDependencies || problem) && <Button size="small" sx={{ alignSelf: 'flex-start' }}
          disabled={busy} onClick={() => { void load(seasonId); }}>{t('removal.recheck')}</Button>}
        {preview?.suggested_season && !preview.can_confirm && <SuggestedSeasonAlert
          season={preview.suggested_season} formatDate={date} disabled={busy} onChoose={chooseSeason} />}
        {needsLaterSeason && <Typography variant="body2">{t('removal.noLaterSeason')}</Typography>}
        {notice && <Alert severity="info">{notice}</Alert>}
        {problem && <Alert severity="error">{t(`geometryChange.errors.${problem}`, {
          defaultValue: t('geometryChange.errors.generic'),
        })}</Alert>}
      </Stack>}
      cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('removal.confirm')}
      cancelButtonProps={{ disabled: busy && Boolean(preview) }}
      confirmButtonProps={{ color: 'error', disabled: busy || !preview?.can_confirm, sx: { whiteSpace: 'nowrap' } }}
      onCancel={() => { if (!busy || !preview) onDone(null); }}
      onConfirm={() => { void confirm(); }} />
  );
}
